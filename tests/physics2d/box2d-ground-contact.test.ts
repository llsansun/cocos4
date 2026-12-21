import { Vec2 } from '../../cocos/core';
import { director, game, Game } from '../../cocos/game';
import { waitForBox2dWasmInstantiation } from '../../cocos/physics-2d/box2d-wasm/instantiated';
import { Node, Scene } from '../../cocos/scene-graph';
import '../../exports/physics-2d-box2d';
import '../../exports/physics-2d-box2d-wasm';
import {
    BoxCollider2D, Collider2D, Contact2DType, ERigidBody2DType, IPhysics2DContact, PhysicsSystem2D, RigidBody2D, selector,
} from '../../exports/physics-2d-framework';

type State = 'ground' | 'on' | 'off' | 'late';
const cases: [State, State, string[]][] = [
    ['ground', 'on', ['A', 'B', 'global']],
    ['ground', 'off', []],
    ['on', 'ground', ['A', 'B', 'global']],
    ['off', 'ground', []],
    ['on', 'on', ['A', 'B', 'global']],
    ['on', 'off', ['A', 'global']],
    ['off', 'on', ['B', 'global']],
    ['off', 'off', []],
    ['late', 'on', ['B', 'global']],
];

beforeAll(async () => {
    game.emit(Game.EVENT_PRE_SUBSYSTEM_INIT);
    await waitForBox2dWasmInstantiation();
    PhysicsSystem2D.constructAndRegister();
});

function addBox (scene: Scene, state: State, dynamic: boolean): BoxCollider2D {
    const node = new Node();
    scene.addChild(node);
    if (state === 'on' || state === 'off') {
        const body = node.addComponent(RigidBody2D);
        body.type = dynamic ? ERigidBody2DType.Dynamic : ERigidBody2DType.Static;
        body.enabledContactListener = state === 'on';
    }
    const box = node.addComponent(BoxCollider2D);
    box.size.set(32, 32);
    box.sensor = true;
    if (state === 'late') {
        // A body added after the collider owns the fixture even though box.body is still null.
        const lateBody = node.addComponent(RigidBody2D);
        lateBody.type = ERigidBody2DType.Static;
        lateBody.enabledContactListener = false;
    }
    box.apply();
    if (state === 'late') expect(box.body).toBeNull();
    return box;
}

describe.each(['box2d', 'box2d-wasm'])('%s contact listeners', (backend) => {
    test.each(cases)('A: %s, B: %s', (stateA, stateB, expected) => {
        const scene = new Scene(backend);
        director.runSceneImmediate(scene);
        selector.switchTo(backend);
        expect(selector.id).toBe(backend);
        const system = PhysicsSystem2D.instance;
        system.gravity = new Vec2();
        system.resetAccumulator();
        const movingA = stateB === 'ground';
        const a = addBox(scene, stateA, movingA);
        const b = addBox(scene, stateB, !movingA);
        const events = [Contact2DType.BEGIN_CONTACT, Contact2DType.END_CONTACT];
        const received: string[][] = [[], []];
        const globals = events.map((event, i) => {
            a.on(event, (self: Collider2D, other: Collider2D) => {
                expect(self === a && other === b).toBe(true);
                received[i].push('A');
            });
            b.on(event, (self: Collider2D, other: Collider2D) => {
                expect(self === b && other === a).toBe(true);
                received[i].push('B');
            });
            const onGlobal = (first: Collider2D, second: Collider2D, contact: IPhysics2DContact) => {
                expect(first === contact.colliderA && second === contact.colliderB).toBe(true);
                expect((first === a && second === b) || (first === b && second === a)).toBe(true);
                received[i].push('global');
            };
            system.on(event, onGlobal);
            return onGlobal;
        });
        try {
            director.tick(1 / 30);
            const overlap = system.testPoint(new Vec2());
            expect(overlap.includes(a) && overlap.includes(b)).toBe(true);
            expect(received[1]).toHaveLength(0);
            (movingA ? a : b).node.setPosition(128, 0, 0);
            director.tick(1 / 30);
            expect(received.map((list) => list.sort())).toEqual([expected, expected]);
        } finally {
            events.forEach((event, i) => system.off(event, globals[i]));
        }
    });
});
