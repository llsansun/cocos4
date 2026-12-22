/**
 * Boot the Cocos4 engine (built with this branch's 3DGS module) in the browser and expose
 * the pieces the demo needs: { cc, game, gfx, device, swapchain }.
 * Mirrors demos/neural-light/game/bootstrap.mjs but targets the WebGL2 backend so the demo
 * runs in any modern browser without WebGPU.
 */
export async function boot(canvas) {
    if (canvas !== document.getElementById('GameCanvas')
        || !canvas.closest('#Cocos3dGameContainer')?.closest('#GameDiv')) {
        throw new Error('Cocos requires GameDiv > Cocos3dGameContainer > GameCanvas.');
    }

    const engine = new URL('./dist/engine/', import.meta.url);
    const cc = await import(new URL('cc.js', engine).href);
    const { game, Game, gfx } = cc;

    await game.init({
        debugMode: cc.DebugMode.ERROR,
        overrideSettings: {
            rendering: { renderMode: gfx.LegacyRenderMode.WEBGL2, customPipeline: false },
            screen: { exactFitScreen: false, frameRate: 60 },
        },
    });

    const { deviceManager } = cc.gfx;
    const device = deviceManager.gfxDevice;
    const swapchain = deviceManager.swapchain;
    if (!cc.director.root?.pipeline) {
        throw new Error('Cocos did not initialize its render pipeline.');
    }

    // Fit the swapchain (canvas backing buffer) to the CSS size of the container. The screen
    // adapter may have measured the layout before the page styles were applied, leaving the
    // canvas at the 300x150 default. Scale by devicePixelRatio for crisp rendering.
    const fitSwapchain = () => {
        const rect = canvas.getBoundingClientRect();
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = Math.max(1, Math.round(rect.width * dpr));
        const h = Math.max(1, Math.round(rect.height * dpr));
        if (w !== canvas.width || h !== canvas.height) {
            // The swapchain only owns the GL texture size; the canvas backing buffer is sized by the
            // element itself, so update both to keep the render target and the page in sync.
            canvas.width = w;
            canvas.height = h;
            cc.director.root.resize(w, h);
        }
    };
    fitSwapchain();
    window.addEventListener('resize', fitSwapchain);

    return { cc, game, gfx: cc.gfx, device, swapchain, fitSwapchain };
}
