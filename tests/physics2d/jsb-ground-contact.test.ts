import { Contact2DType, PhysicsSystem2D } from '../../exports/physics-2d-framework';
import { PhysicsContactListener } from '../../cocos/physics-2d/box2d-jsb/platform/physics-contact-listener';
import { b2Shape2D } from '../../cocos/physics-2d/box2d-jsb/shapes/shape-2d';
import { PhysicsContact, b2ContactExtends } from '../../cocos/physics-2d/box2d-jsb/physics-contact';

const ground = {};

afterEach(() => {
    jest.restoreAllMocks();
});

test.each([
    { name: 'ground first', reverse: false, groundA: true, listenB: true, notifyA: true },
    { name: 'ground second', reverse: true, groundA: true, listenB: true, notifyA: true },
    { name: 'listener off', reverse: false, groundA: true, listenB: false, notifyA: false },
    { name: 'late body with no cached owner', reverse: false, groundA: false, listenB: true, notifyA: false },
])('JSB ground contact | $name', ({ reverse, groundA, listenB, notifyA }) => {
    const system = { physicsWorld: { groundBodyImpl: ground }, emit: jest.fn() };
    jest.spyOn(PhysicsSystem2D, 'instance', 'get').mockReturnValue(system as unknown as PhysicsSystem2D);
    const shapeA = new b2Shape2D();
    const shapeB = new b2Shape2D();
    const a = { impl: shapeA, body: null, emit: jest.fn() };
    const b = { impl: shapeB, body: { enabledContactListener: listenB }, emit: jest.fn() };
    Object.assign(shapeA, { _collider: a, _body: groundA ? ground : {} });
    Object.assign(shapeB, { _collider: b, _body: {}, _rigidBody: b.body });
    const fa = { m_userData: shapeA };
    const fb = { m_userData: shapeB };
    const native = {
        GetFixtureA: () => reverse ? fb : fa,
        GetFixtureB: () => reverse ? fa : fb,
    } as unknown as b2ContactExtends;
    const listener = new PhysicsContactListener();
    const contact = new PhysicsContact();
    listener.setBeginContact(() => {
        contact.init(native);
        contact.emit(Contact2DType.BEGIN_CONTACT);
    });
    listener.setEndContact(() => contact.emit(Contact2DType.END_CONTACT));
    if (listenB) listener.registerContactFixture(fb);
    listener.BeginContact(native);
    // A rebuild can replace the fixture owner before the old contact ends.
    Object.assign(shapeA, { _body: {}, _rigidBody: { enabledContactListener: false } });
    listener.EndContact(native);

    const events = [Contact2DType.BEGIN_CONTACT, Contact2DType.END_CONTACT];
    expect(a.emit.mock.calls).toEqual(notifyA ? events.map((type) => [type, a, b, contact]) : []);
    expect(b.emit.mock.calls).toEqual(listenB ? events.map((type) => [type, b, a, contact]) : []);
    expect(system.emit.mock.calls).toEqual(listenB ? events.map((type) => [type, reverse ? b : a, reverse ? a : b, contact]) : []);
});
