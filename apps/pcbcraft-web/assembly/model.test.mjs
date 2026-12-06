import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {Box3, Group, Vector3} from 'three';
import {buildAssembly} from './model.mjs';

const point = (x_nm, y_nm) => ({x_nm, y_nm});
const outline = [{closed: true, points: [point(-40000000, -25000000), point(40000000, -25000000),
  point(40000000, 25000000), point(-40000000, 25000000)]}];
const pin = (number, x, y) => ({number, point: point(x, y), drill_nm: 1000000, size_nm: [1700000, 1700000]});

test('assembly transforms front and rotated back headers onto the matching pad positions', () => {
  const base = {reference: 'J1', definition: 'header-1x02-254', position: point(17000000, -9000000)};
  const front = {...base, rotation: 0, bottom: false, pads: [pin('1', 15730000, -9000000), pin('2', 18270000, -9000000)]};
  const back = {...base, reference: 'J2', rotation: 90, bottom: true,
    pads: [pin('1', 17000000, -10270000), pin('2', 17000000, -7730000)]};
  const fallback = {...back, reference: 'J3', pads: [pin('1', 0, 0), pin('2', 0, 0)]};
  const result = buildAssembly({
    version: 1, thickness_nm: 1600000, outlines: outline, components: [front, back, fallback],
  }, new Map([['header-1x02-254', {scene:new Group(), source:{path:'verified-header'}}]]));

  assert.deepEqual(result.resolved, ['J1', 'J2']);
  assert.deepEqual(result.approximate, ['J3']);
  assert.equal(result.root.getObjectByName('J3').userData.approximate, true);
  const size = new Box3().setFromObject(result.pcb).getSize(new Vector3());
  assert.ok(size.distanceTo(new Vector3(.08, .0016, .05)) < 1e-8);
  for (const [ref, y, direction] of [['J1', .01014, 1], ['J2', -.00854, -1]]) {
    const target = result.root.getObjectByName(ref + '.target');
    const position = target.getWorldPosition(new Vector3());
    assert.ok(position.distanceTo(new Vector3(.017, y, -.009)) < 1e-8);
    const up = target.localToWorld(new Vector3(0, 1, 0)).sub(position);
    assert.ok(up.distanceTo(new Vector3(0, direction, 0)) < 1e-8);
  }
});

test('3- and 4-pin headers require the exact numbered pad row and preserve unmatched bodies', () => {
  const fixture = (count, rotation, bottom) => {
    const component = {reference:'J' + count, definition:`header-1x0${count}-254`,
      position:point(1000000, 2000000), rotation, bottom};
    const pads = Array.from({length:count}, (_, i) => {
      const offset = (i - (count - 1) / 2) * 2540000;
      return rotation === 90 ? pin(String(i + 1), 1000000 + offset, 2000000) :
        pin(String(i + 1), 1000000, 2000000 + offset);
    });
    return {...component, pads};
  };
  const j3 = fixture(3, 0, false);
  const j4 = fixture(4, 90, true);
  const wrongDrill = {...j3, reference:'J5', pads:j3.pads.map(pad=>({...pad, drill_nm:900000}))};
  const unmatched = {...j3, reference:'U1', definition:'soic8'};
  const snapshot = {version:1, thickness_nm:1600000, outlines:outline, components:[j3, j4, wrongDrill, unmatched]};
  const models = new Map([3, 4].map(count => [`header-1x0${count}-254`,
    {scene:new Group(), source:{path:'verified-header-' + count}}]));
  const assembly = buildAssembly(snapshot, models);
  assert.deepEqual(assembly.resolved, ['J3', 'J4']);
  assert.deepEqual(assembly.approximate, ['J5', 'U1']);
  assert.equal(assembly.root.getObjectByName('J5.target'), undefined);
  assert.equal(assembly.root.getObjectByName('U1').userData.approximate, true);
  for (const [name, y] of [['J3', .01014], ['J4', -.00854]]) {
    const target = assembly.root.getObjectByName(name + '.target');
    assert(target.getWorldPosition(new Vector3()).distanceTo(new Vector3(.001, y, .002)) < 1e-8);
  }
});
