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
  }, new Group());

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
