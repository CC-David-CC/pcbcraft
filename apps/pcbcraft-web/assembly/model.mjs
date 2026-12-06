import {
  BoxGeometry, ExtrudeGeometry, Group, Mesh, MeshStandardMaterial, Path, Shape, Vector2, Vector3,
} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {MeshoptDecoder} from 'three/addons/libs/meshopt_decoder.module.js';
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js';

export const connector = Object.freeze({
  path: 'engine/Connector_PinHeader_2.54mm__PinHeader_1x02_P2.54mm_Vertical/Connector_PinHeader_2.54mm__PinHeader_1x02_P2.54mm_Vertical.glb',
  revision: 'a0781948aa2016bf76cd04011dc1f7f6950d7b6a',
  sha256: '87e63423516b56c795b3a03c58f981094ac69b9f3ca396e41949f6ec21a9ee6e',
  license: 'CC-BY-SA-4.0',
  authors: 'KiCad Librarians and contributors',
});
const headerSpecs = new Map([
  ['header-1x02-254', {count:2, rotation:Math.PI / 2,
    sha256:'0ef88ad2a69603f670698ebcbf70fdf19e5ced3c47ed4a4beaa47b3253ddd521'}],
  ['header-1x03-254', {count:3, rotation:0,
    sha256:'2f5d701a2e48510033be454ebd048d4030bed1938d4bc606f6cfcd7a0794bc51'}],
  ['header-1x04-254', {count:4, rotation:0,
    sha256:'9ca909a1689d53d5b100ab164357b9696654dd103cdfbc072b9b3a6512e024b9'}],
]);
const libraryRoot = '/assets/model-library/';
const nm = 1e-9;
const origin = p => new Vector2(p.x_nm * nm, p.y_nm * nm);
const same = (a, b) => a.x_nm === b.x_nm && a.y_nm === b.y_nm;

async function readModel(bytes, sha256) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hash = Array.from(digest, value => value.toString(16).padStart(2, '0')).join('');
  if (hash !== sha256) throw Error('Model checksum did not match the verified asset.');
  const model = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(bytes, '');
  return model.scene;
}

export async function readConnector(bytes) {
  try {
    return {scene:await readModel(bytes, connector.sha256), source:connector};
  } catch (error) {
    throw Error('Choose the documented CodePawl pin-header engine GLB.', {cause:error});
  }
}

export async function readBoardModels(snapshot, signal) {
  const needed = new Map();
  for (const component of snapshot.components) {
    const spec = headerSpecs.get(component.definition);
    if (spec && !needed.has(component.definition) && verifiedHeader(component, placeComponent(component, 0), spec)) {
      needed.set(component.definition, spec);
    }
  }
  if (!needed.size) return {models:new Map(), unavailable:false};

  const manifest = await fetch(libraryRoot + 'kicad-3d-glb.json', {signal});
  if (!manifest.ok) throw Error('The KiCad library is unavailable.');
  const catalog = await manifest.json();
  if (catalog.schema !== 'webos-glb-catalog/1' || catalog.revision !== connector.revision ||
      catalog.tier !== 'web' || !Array.isArray(catalog.assets)) throw Error('The KiCad library needs a verified revision.');

  const results = await Promise.allSettled([...needed].map(async ([definition, spec]) => {
    const category = 'Connector_PinHeader_2.54mm';
    const id = category + '__PinHeader_1x0' + spec.count + '_P2.54mm_Vertical';
    const path = 'electronics/kicad/' + category + '/' + id + '/' + id + '.glb';
    const upstreamPath = 'objects/' + id + '/' + id + '.glb';
    const entry = catalog.assets.find(item => item.id === id && item.path === path && item.sha256 === spec.sha256);
    if (!entry || entry.upstreamPath !== upstreamPath) throw Error('No verified model for ' + definition + '.');
    const response = await fetch(libraryRoot + catalog.revision + '/' + path, {signal});
    if (!response.ok) throw Error('Could not download the model for ' + definition + '.');
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength !== entry.bytes) throw Error('Model length did not match the catalog.');
    const model = await readModel(bytes, spec.sha256);
    return [definition, {scene:model, source:{
      id, path:upstreamPath, revision:catalog.revision, sha256:spec.sha256,
      license:connector.license, authors:connector.authors,
    }}];
  }));
  const models = new Map(results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []));
  return {models, unavailable:models.size !== needed.size};
}

function stitchOutlines(drawings) {
  const open = drawings.filter(drawing => !drawing.closed).map(drawing => [...drawing.points]);
  const closed = drawings.filter(drawing => drawing.closed).map(drawing => drawing.points);
  while (open.length) {
    const path = open.pop();
    while (!same(path[0], path.at(-1))) {
      const end = path.at(-1);
      const index = open.findIndex(points => same(points[0], end) || same(points.at(-1), end));
      if (index < 0) throw Error('Close the Board Outline before previewing the assembly.');
      const [next] = open.splice(index, 1);
      if (!same(next[0], end)) next.reverse();
      path.push(...next.slice(1));
    }
    path.pop();
    closed.push(path);
  }
  if (closed.some(path => path.length < 3)) throw Error('Board Outline needs at least three vertices per contour.');
  return closed;
}

function contains(point, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i], b = polygon[j];
    if ((a.y > point.y) !== (b.y > point.y) &&
        point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function substrate(drawings, components, thickness) {
  let paths = stitchOutlines(drawings).map(path => path.map(origin));
  const approximate = paths.length === 0;
  if (approximate) {
    const positions = components.flatMap(component => [origin(component.position), ...component.pads.map(pad => origin(pad.point))]);
    const range = positions.reduce(({left, top, right, bottom}, point) => ({
      left: Math.min(left, point.x - .003), top: Math.min(top, point.y - .003),
      right: Math.max(right, point.x + .003), bottom: Math.max(bottom, point.y + .003),
    }), {left: .003, top: .003, right: -.003, bottom: -.003});
    if (!positions.length) throw Error('Draw a Board Outline or place a part before opening the preview.');
    paths = [[new Vector2(range.left, range.top), new Vector2(range.right, range.top),
      new Vector2(range.right, range.bottom), new Vector2(range.left, range.bottom)]];
  }

  const contours = paths.map(path => ({path, depth: paths.filter(other => other !== path && contains(path[0], other)).length}));
  const shapes = contours.filter(contour => contour.depth % 2 === 0).map(contour => {
    const shape = new Shape(contour.path);
    shape.holes = contours.filter(other => other.depth === contour.depth + 1 && contains(other.path[0], contour.path))
      .map(hole => new Path(hole.path));
    return shape;
  });
  const material = new MeshStandardMaterial({color: approximate ? '#466752' : '#087f58', roughness: .8});
  const geometry = new ExtrudeGeometry(shapes, {depth: thickness, bevelEnabled: false});
  // (PCB X, PCB Y down, extrusion Z) -> (glTF X, up, Z).
  geometry.rotateX(Math.PI / 2);
  geometry.translate(0, thickness, 0);
  geometry.computeBoundingBox();
  const mesh = new Mesh(geometry, material);
  mesh.name = 'PCB';
  mesh.userData.approximateOutline = approximate;
  return mesh;
}

function placeComponent(component, thickness) {
  const placement = new Group();
  placement.name = component.reference;
  placement.userData = {side:component.bottom ? 'back' : 'front', package:component.definition};
  placement.position.set(component.position.x_nm * nm, component.bottom ? 0 : thickness, component.position.y_nm * nm);
  placement.rotation.y = component.rotation * Math.PI / 180;
  if (component.bottom) placement.rotateZ(Math.PI);
  return placement;
}

function verifiedHeader(component, placement, spec) {
  if (component.pads.length !== spec.count) return false;
  for (let i = 0; i < spec.count; i++) {
    const pad = component.pads.find(candidate => candidate.number === String(i + 1));
    if (!pad || pad.drill_nm !== 1_000_000 ||
        pad.size_nm[0] !== 1_700_000 || pad.size_nm[1] !== 1_700_000) return false;
    const offset = (i - (spec.count - 1) / 2) * .00254;
    const point = placement.localToWorld(new Vector3(
      Math.sin(spec.rotation) * offset, 0, Math.cos(spec.rotation) * offset));
    if (Math.hypot(point.x - pad.point.x_nm * nm, point.z - pad.point.y_nm * nm) >= 1e-8) return false;
  }
  return true;
}

function approximateBody(component, placement, material) {
  const limits = component.pads.reduce((box, pad) => {
    const point = placement.worldToLocal(new Vector3(pad.point.x_nm * nm, placement.position.y, pad.point.y_nm * nm));
    const [width, depth] = pad.size_nm.map(size => Math.max(.0007, size * nm));
    return {
      left: Math.min(box.left, point.x - width / 2), right: Math.max(box.right, point.x + width / 2),
      front: Math.min(box.front, point.z - depth / 2), back: Math.max(box.back, point.z + depth / 2),
    };
  }, {left: -.00065, right: .00065, front: -.00065, back: .00065});
  const height = .0016;
  const mesh = new Mesh(new BoxGeometry(limits.right - limits.left, height, limits.back - limits.front), material);
  mesh.name = 'Approximate body';
  mesh.position.set((limits.left + limits.right) / 2, height / 2, (limits.front + limits.back) / 2);
  return mesh;
}

export function buildAssembly(snapshot, models = new Map()) {
  if (snapshot?.version !== 1) throw Error('Unsupported PCBCraft board snapshot.');
  const fallbackThickness = !(snapshot.thickness_nm > 0);
  const thickness = fallbackThickness ? .0016 : snapshot.thickness_nm * nm;
  const root = new Group();
  root.name = 'BoardAssembly';
  root.userData = {
    board: snapshot.board, revision: snapshot.revision, thicknessMetres: thickness,
    approximateThickness: fallbackThickness,
    sources: [],
  };
  const pcb = substrate(snapshot.outlines, snapshot.components, thickness);
  root.add(pcb);
  const approximate = [];
  const resolved = [];
  const fallback = new MeshStandardMaterial({color: '#c97b40', roughness: .82});
  for (const component of snapshot.components) {
    const placement = placeComponent(component, thickness);
    const loaded = models.get(component.definition);
    const spec = headerSpecs.get(component.definition);
    if (loaded && spec && verifiedHeader(component, placement, spec)) {
      const model = loaded.scene.clone(true);
      model.rotation.y = spec.rotation;
      model.position.y = -.003;
      placement.add(model);
      const target = new Group();
      target.name = component.reference + '.target';
      target.position.set(0, .00854, 0);
      target.userData = {matingDirectionLocal: [0, 1, 0]};
      placement.add(target);
      placement.userData.source = loaded.source.path;
      if (!root.userData.sources.includes(loaded.source)) root.userData.sources.push(loaded.source);
      resolved.push(component.reference);
    } else {
      placement.add(approximateBody(component, placement, fallback));
      placement.userData.approximate = true;
      approximate.push(component.reference);
    }
    root.add(placement);
  }
  return {root, pcb, thickness, approximate, resolved};
}

export function exportAssembly(root) {
  return new GLTFExporter().parseAsync(root, {binary: true, onlyVisible: true});
}
