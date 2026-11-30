import { Mask } from '../../cocos/2d/components/mask';
import { UITransform } from '../../cocos/2d/framework/ui-transform';
import { Vec2 } from '../../cocos/core';
import { Node } from '../../cocos/scene-graph/node';

test('rounded mask input description matches its clamped radius and actual corner hit test', () => {
    const node = new Node();
    const transform = node.addComponent(UITransform);
    transform.setContentSize(200, 100);
    transform.setAnchorPoint(0.25, 0.5);
    const mask = node.addComponent(Mask);
    mask.radius = 80;

    expect(mask.getHitTestShape()).toEqual({
        kind: 'rounded-rect',
        localBounds: { left: -50, bottom: -50, right: 150, top: 50 },
        radius: 50,
        inverted: false,
    });
    expect(mask.isHit(new Vec2(0, 0))).toBe(true);
    expect(mask.isHit(new Vec2(-49, 49))).toBe(false);
});

test('stencil mask describes the rectangular input fallback', () => {
    const node = new Node();
    node.addComponent(UITransform);
    const mask = node.addComponent(Mask);
    mask.type = Mask.Type.GRAPHICS_STENCIL;
    expect(mask.getHitTestShape()).toMatchObject({ kind: 'rect-fallback', radius: null });
    expect(mask.isHit(new Vec2(0, 0))).toBe(true);
});
