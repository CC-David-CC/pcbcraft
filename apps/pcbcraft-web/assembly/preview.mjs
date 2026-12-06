import {
  AmbientLight, Box3, Color, DirectionalLight, PerspectiveCamera, Scene, Vector3, WebGLRenderer,
} from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {buildAssembly, connector, exportAssembly, readBoardModels, readConnector} from './model.mjs';

const dialog = document.querySelector('#pcbcraft_assembly');
const viewport = document.querySelector('#pcbcraft_assembly_view');
const launch = document.querySelector('#pcbcraft_assembly_open');
const modelInput = document.querySelector('#pcbcraft_assembly_model');
const status = document.querySelector('#pcbcraft_assembly_status');
const save = document.querySelector('#pcbcraft_assembly_save');
const sourceLink = document.querySelector('#pcbcraft_assembly_source');
const hosted = new URLSearchParams(location.search).get('host') === 'webos-account';
const modelURL = 'https://huggingface.co/datasets/codepawl/kicad-3d-glb/resolve/' +
  connector.revision + '/' + connector.path;
sourceLink.href = modelURL;
save.textContent = hosted ? 'Save GLB in Files' : 'Download GLB';

let generation = 0;
let renderer, controls, observer;
let header, assembly, snapshot, modelRead;
let catalogModels = new Map();
let unavailable = false;
const scene = new Scene();
scene.background = new Color('#111a20');
scene.add(new AmbientLight(0xffffff, 1.5));
const key = new DirectionalLight(0xffffff, 2);
key.position.set(1, 2, 1);
scene.add(key);
const camera = new PerspectiveCamera(43, 1, .0001, 20);

function render() {
  renderer?.render(scene, camera);
}

function release(root) {
  const resources = new Set();
  const images = new Set();
  root.removeFromParent();
  root.traverse(node => {
    if (node.geometry) resources.add(node.geometry);
    if (node.material) resources.add(node.material);
    for (const value of Object.values(node.material ?? {})) {
      if (value?.isTexture) {
        resources.add(value);
        if (value.source?.data?.close) images.add(value.source.data);
      }
    }
  });
  for (const resource of resources) resource.dispose();
  for (const image of images) image.close();
}

function releaseAssembly() {
  if (!assembly) return;
  // Placements borrow geometry and materials from the loaded model scenes.
  for (const part of assembly.root.children) {
    if (part.userData.source) part.clear();
  }
  release(assembly.root);
  assembly = null;
}

function reset() {
  generation++;
  modelRead?.abort();
  modelRead = null;
  observer?.disconnect();
  controls?.dispose();
  releaseAssembly();
  for (const model of catalogModels.values()) release(model.scene);
  catalogModels.clear();
  renderer?.dispose();
  renderer?.forceContextLoss();
  renderer = controls = observer = null;
  viewport.replaceChildren();
}

async function readSnapshot(ticket) {
  if (typeof window.pcbcraftAssemblyWake !== 'function') throw Error('Wait for the PCB editor to finish starting.');
  window.pcbcraftAssemblyRequest = ticket;
  window.pcbcraftAssemblyWake();
  const deadline = performance.now() + 5000;
  while (ticket === generation && dialog.open && performance.now() < deadline) {
    if (window.pcbcraftAssemblyReply) {
      const packet = JSON.parse(window.pcbcraftAssemblyReply);
      window.pcbcraftAssemblyReply = undefined;
      if (packet.ticket === ticket) {
        if (packet.error) throw Error(packet.error);
        return packet.board;
      }
    }
    await new Promise(resolve => requestAnimationFrame(resolve));
  }
  throw Error('The PCB editor did not return a board snapshot.');
}

function show(board) {
  releaseAssembly();
  const models = new Map(catalogModels);
  if (header) models.set('header-1x02-254', header);
  assembly = buildAssembly(board, models);
  scene.add(assembly.root);
  const box = new Box3().setFromObject(assembly.root);
  const center = box.getCenter(new Vector3());
  const radius = Math.max(.002, box.getSize(new Vector3()).length());
  controls.target.copy(center);
  camera.position.copy(center).addScaledVector(new Vector3(.6, .8, 1), radius);
  controls.update();
  const conditions = [
    assembly.pcb.userData.approximateOutline && 'Estimated outline. Add Board Outline to export.',
    assembly.root.userData.approximateThickness && 'Nominal thickness 1.6 mm.',
    unavailable && 'Some KiCad models could not be loaded.',
    assembly.resolved.length && 'Verified models: ' + assembly.resolved.join(', ') + '.',
    assembly.approximate.length && 'Orange approximate bodies: ' + assembly.approximate.join(', ') + '.',
  ];
  status.textContent = conditions.filter(Boolean).join(' ');
  save.disabled = assembly.pcb.userData.approximateOutline;
  render();
}

launch.addEventListener('click', async () => {
  dialog.showModal();
  const ticket = ++generation;
  status.textContent = 'Reading the current board…';
  save.disabled = true;
  modelInput.disabled = true;
  unavailable = false;
  try {
    snapshot = await readSnapshot(ticket);
    if (ticket !== generation || !dialog.open) return;
    renderer = new WebGLRenderer({antialias: true});
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.domElement.setAttribute('aria-label', 'PCB assembly 3D viewport');
    viewport.append(renderer.domElement);
    controls = new OrbitControls(camera, renderer.domElement);
    controls.addEventListener('change', render);
    observer = new ResizeObserver(() => {
      if (!renderer || !viewport.clientWidth || !viewport.clientHeight) return;
      camera.aspect = viewport.clientWidth / viewport.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(viewport.clientWidth, viewport.clientHeight, false);
      render();
    });
    observer.observe(viewport);
    if (hosted) {
      status.textContent = 'Loading verified KiCad models…';
      modelRead = new AbortController();
      try {
        const result = await readBoardModels(snapshot, modelRead.signal);
        if (ticket !== generation || !dialog.open) {
          for (const model of result.models.values()) release(model.scene);
          return;
        }
        catalogModels = result.models;
        unavailable = result.unavailable;
      } catch (_) {
        if (ticket !== generation || !dialog.open) return;
        unavailable = true;
      }
    }
    show(snapshot);
  } catch (error) {
    if (ticket === generation && dialog.open) status.textContent = error.message;
  } finally {
    if (ticket === generation) modelInput.disabled = false;
  }
});

modelInput.addEventListener('change', async () => {
  const file = modelInput.files[0];
  modelInput.value = '';
  if (!file || !assembly) return;
  const ticket = generation;
  try {
    if (file.size > 100_000) throw Error('The documented connector model is under 100 kB.');
    const next = await readConnector(await file.arrayBuffer());
    if (ticket !== generation || !dialog.open) { release(next.scene); return; }
    if (header) {
      // Existing visible placements are released by show() before the old source is freed.
      const previous = header;
      header = next;
      try { show(snapshot); } finally { release(previous.scene); }
    } else {
      header = next;
      show(snapshot);
    }
  } catch (error) {
    if (ticket === generation && dialog.open) status.textContent = error.message;
  }
});

save.addEventListener('click', async () => {
  if (!assembly || save.disabled) return;
  const ticket = generation;
  const root = assembly.root;
  save.disabled = true;
  modelInput.disabled = true;
  try {
    const bytes = new Uint8Array(await exportAssembly(root));
    if (ticket !== generation || !dialog.open) return;
    const name = (snapshot.name.replace(/[^a-zA-Z0-9 _.-]/g, '_').slice(0, 100) || 'Board') + '.glb';
    if (hosted) {
      window.pcbcraftAssemblyExport = {name, bytes};
      window.pcbcraftAssemblyWake();
      status.textContent = 'Choose the destination in WebOS Files.';
    } else {
      const url = URL.createObjectURL(new Blob([bytes], {type: 'model/gltf-binary'}));
      Object.assign(document.createElement('a'), {href: url, download: name}).click();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      status.textContent = 'GLB prepared for download.';
    }
  } catch (error) {
    if (ticket === generation && dialog.open) status.textContent = error.message;
  } finally {
    if (ticket === generation) {
      if (assembly) save.disabled = assembly.pcb.userData.approximateOutline;
      modelInput.disabled = false;
    }
  }
});

dialog.addEventListener('close', () => {
  reset();
  modelInput.disabled = false;
});
