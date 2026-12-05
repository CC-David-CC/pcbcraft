import {
  BoxGeometry, ExtrudeGeometry, Group, Mesh, MeshStandardMaterial, Path, Shape, Vector2, Vector3,
} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js';

export const connector = Object.freeze({
  path: 'engine/Connector_PinHeader_2.54mm__PinHeader_1x02_P2.54mm_Vertical/Connector_PinHeader_2.54mm__PinHeader_1x02_P2.54mm_Vertical.glb',
  revision: 'a0781948aa2016bf76cd04011dc1f7f6950d7b6a',
  sha256: '87e63423516b56c795b3a03c58f981094ac69b9f3ca396e41949f6ec21a9ee6e',
  license: 'CC-BY-SA-4.0',
  authors: 'KiCad Librarians and contributors',
});
const nm = 1e-9;
const origin = p => new Vector2(p.x_nm * nm, p.y_nm * nm);
const same = (a, b) => a.x_nm === b.x_nm && a.y_nm === b.y_nm;

export async function readConnector(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hash = Array.from(digest, value => value.toString(16).padStart(2, '0')).join('');
  if (hash !== connector.sha256) throw Error('Choose the documented CodePawl pin-header engine GLB.');
  const model = await new GLTFLoader().parseAsync(bytes, '');
  return model.scene;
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

function verifiedHeader(component, placement) {
  if (component.definition !== 'header-1x02-254' || component.pads.length !== 2) return false;
  const padMatches = (number, localX) => {
    const pad = component.pads.find(candidate => candidate.number === number);
    if (!pad || pad.drill_nm !== 1_000_000 || pad.size_nm.some(size => size !== 1_700_000)) return false;
    const point = placement.localToWorld(new Vector3(localX, 0, 0));
    return Math.hypot(point.x - pad.point.x_nm * nm, point.z - pad.point.y_nm * nm) < 1e-8;
  };
  return padMatches('1', -.00127) && padMatches('2', .00127);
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

export function buildAssembly(snapshot, header) {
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
    const placement = new Group();
    placement.name = component.reference;
    placement.userData = {side: component.bottom ? 'back' : 'front', package: component.definition};
    placement.position.set(component.position.x_nm * nm, component.bottom ? 0 : thickness, component.position.y_nm * nm);
    placement.rotation.y = component.rotation * Math.PI / 180;
    if (component.bottom) placement.rotateZ(Math.PI);
    if (header && verifiedHeader(component, placement)) {
      const model = header.clone(true);
      model.rotation.y = Math.PI / 2;
      model.position.y = -.003;
      placement.add(model);
      const target = new Group();
      target.name = component.reference + '.target';
      target.position.set(0, .00854, 0);
      target.userData = {matingDirectionLocal: [0, 1, 0]};
      placement.add(target);
      placement.userData.source = connector.path;
      resolved.push(component.reference);
    } else {
      placement.add(approximateBody(component, placement, fallback));
      placement.userData.approximate = true;
      approximate.push(component.reference);
    }
    root.add(placement);
  }
  if (resolved.length) root.userData.sources.push(connector);
  return {root, pcb, thickness, approximate, resolved};
}

export function exportAssembly(root) {
  return new GLTFExporter().parseAsync(root, {binary: true, onlyVisible: true});
}
