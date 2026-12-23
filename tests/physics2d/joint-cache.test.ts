import { Vec2 } from '../../cocos/core';
import { director, game, Game } from '../../cocos/game';
import { waitForBox2dWasmInstantiation } from '../../cocos/physics-2d/box2d-wasm/instantiated';
import { Node, Scene } from '../../cocos/scene-graph';
import '../../exports/physics-2d-builtin';
import '../../exports/physics-2d-box2d-wasm';
import '../../exports/physics-2d-box2d';
import { BoxCollider2D, HingeJoint2D, PhysicsSystem2D, RigidBody2D, selector } from '../../exports/physics-2d-framework';

beforeAll(async () => {
    game.emit(Game.EVENT_PRE_SUBSYSTEM_INIT);
    PhysicsSystem2D.constructAndRegister();
    await waitForBox2dWasmInstantiation();
});

function switchScene (backend: string): Node {
    const scene = new Scene(backend);
    director.runSceneImmediate(scene);
    selector.switchTo(backend);
    expect(selector.id).toBe(backend);
    const node = new Node('pivot');
    scene.addChild(node);
    return node;
}

test.each(['box2d', 'box2d-wasm'])('%s creates a working hinge after a Builtin scene', (backend) => {
    const system = PhysicsSystem2D.instance;
    try {
        const builtin = switchScene('builtin');
        builtin.addComponent(RigidBody2D);
        expect(builtin.addComponent(HingeJoint2D).impl?.impl).toBeNull();

        const node = switchScene(backend);
        const body = node.addComponent(RigidBody2D);
        body.gravityScale = 0;
        node.addComponent(BoxCollider2D);
        const hinge = node.addComponent(HingeJoint2D);
        hinge.apply();
        expect(hinge.impl?.impl).toBeTruthy();
        body.linearVelocity = new Vec2(3, 0);
        for (let i = 0; i < 10; ++i) system.step(1 / 60);
        system.physicsWorld.syncPhysicsToScene();
        expect(node.worldPosition.x).toBeCloseTo(0, 3);

        const other = switchScene('builtin');
        other.addComponent(RigidBody2D);
        expect(other.addComponent(HingeJoint2D).impl?.impl).toBeNull();
    } finally {
        switchScene('box2d');
    }
});
