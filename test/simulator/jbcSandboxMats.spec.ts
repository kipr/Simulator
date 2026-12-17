import { AbstractMesh, InstancedMesh, NullEngine, Scene, StandardMaterial } from '@babylonjs/core';
import { createObject } from '../../src/simulator/babylonBindings/createSceneObjects/createObjects';
import { preBuiltTemplates } from '../../src/simulator/definitions/nodes';
import { JBC_Sandbox } from '../../src/simulator/definitions/scenes/jbcSandbox';

async function createSandboxMesh(id: string, scene: Scene): Promise<AbstractMesh> {
  const node = JBC_Sandbox.nodes[id];
  if (node.type !== 'from-jbc-template') throw new Error(`Expected a JBC template for ${id}`);
  const template = preBuiltTemplates[node.templateId];
  if (template.type !== 'object') throw new Error(`Expected an object template for ${id}`);
  const mesh = await createObject({ ...node, ...template }, JBC_Sandbox, null, scene);
  if (!(mesh instanceof AbstractMesh)) throw new Error(`Expected a mesh for ${id}`);
  return mesh;
}

describe('JBC Sandbox mesh instancing', () => {
  let engine: NullEngine;
  let scene: Scene;

  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
  });

  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  it.each([
    ['matA', 'matB'],
    ['matB', 'matA'],
  ])('preserves each mat texture when %s is loaded before %s', async (first, second) => {
    const mats = {
      [first]: await createSandboxMesh(first, scene),
      [second]: await createSandboxMesh(second, scene),
    };

    expect(mats.matA.isVisible).toBe(true);
    expect(mats.matB.isVisible).toBe(false);
    expect((mats.matA.material as StandardMaterial).diffuseTexture?.name).toBe('/static/textures/KIPR_Surface_A.png');
    expect((mats.matB.material as StandardMaterial).diffuseTexture?.name).toBe('/static/textures/KIPR_Surface_B.png');
  });

  it('still instances cans with the same appearance', async () => {
    const source = await createSandboxMesh('can1', scene);
    const instance = await createSandboxMesh('can2', scene);
    expect(instance).toBeInstanceOf(InstancedMesh);
    expect((instance as InstancedMesh).sourceMesh).toBe(source);
  });
});
