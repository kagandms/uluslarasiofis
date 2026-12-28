import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { enterSoftly, slideBox, SOFT_MOTION, softenDetails, waitForEntrance } from '../src/public/softMotion.js';

/** jsdom has no Web Animations API: this one records every animation and ends it only when the test says so. */
function createPage(context, { hasAnimations = true, isMotionReduced = false } = {}) {
    const dom = new JSDOM(`<!doctype html><body>
        <details><summary>Soru</summary><p>Yanıt</p><a href="#">Bağlantı</a></details>
        <div style="row-gap: 8px"><button>Aç</button><div id="box" hidden><button>Seçenek</button></div></div></body>`);
    context.after(() => dom.window.close());
    const { window } = dom;
    const { document } = window;
    window.matchMedia = () => ({ matches: isMotionReduced });
    let isHidden = false;
    Object.defineProperty(document, 'hidden', { get: () => isHidden });
    const animations = [];
    if (hasAnimations) {
        window.Element.prototype.animate = function animate(frames, options) {
            const animation = { element: this, frames, options, isCancelled: false, playState: 'running', cancel() { this.isCancelled = true; } };
            animations.push(animation);
            return animation;
        };
    }
    const details = document.querySelector('details');
    softenDetails(details);
    return {
        window, document, animations, details,
        summary: details.querySelector('summary'),
        content: details.querySelector('.soft-details-box'),
        link: details.querySelector('a'),
        goToBackground() {
            isHidden = true;
            document.dispatchEvent(new window.Event('visibilitychange'));
        }
    };
}

function assertAtRest(page, isOpen) {
    assert.equal(page.details.open, isOpen);
    assert.equal(page.details.hasAttribute('data-closing'), false);
    assert.equal(page.content.hasAttribute('inert'), false);
    assert.equal(page.content.style.overflow, '');
    assert.ok(page.animations.every(({ isCancelled }) => isCancelled), 'no animation holds the box');
}

test('a disclosure opens and closes with motion, and its content is gone only after it', (context) => {
    const page = createPage(context);
    page.summary.click();
    assert.equal(page.details.open, true, 'open at once, so the content is there even if the motion never runs');
    assert.equal(page.animations[0].element, page.content);
    assert.equal(page.animations[0].options.duration, SOFT_MOTION.openMs);
    page.animations[0].onfinish();
    assertAtRest(page, true);

    page.link.focus();
    page.summary.click();
    assert.equal(page.details.open, true);
    assert.ok(page.details.hasAttribute('data-closing'), 'looks closed at once');
    assert.ok(page.content.hasAttribute('inert'), 'nothing in a closing part can be reached');
    assert.equal(page.document.activeElement, page.summary);
    page.animations[1].onfinish();
    assertAtRest(page, false);
});

test('fast taps end where the last one says, and a late end of an earlier motion changes nothing', (context) => {
    const page = createPage(context);
    for (let taps = 1; taps <= 5; taps += 1) page.summary.click();
    assert.equal(page.animations.length, 5);
    page.animations.slice(0, 4).forEach((animation) => {
        assert.ok(animation.isCancelled);
        animation.onfinish();
    });
    assert.equal(page.details.open, true);
    page.animations[4].onfinish();
    assertAtRest(page, true);
    page.summary.click();
    page.summary.click();
    page.animations[5].onfinish();
    page.animations[6].onfinish();
    assertAtRest(page, true);
});

test('a hidden tab ends the motion at once, and nothing starts in it', (context) => {
    const page = createPage(context);
    page.summary.click();
    page.animations[0].onfinish();
    page.summary.click();
    page.goToBackground();
    assertAtRest(page, false);
    page.summary.click();
    assert.equal(page.animations.length, 2);
    assertAtRest(page, true);
});

test('a motion whose end is never reported still closes the part', async (context) => {
    const page = createPage(context);
    page.summary.click();
    page.summary.click();
    await new Promise((resolve) => setTimeout(resolve, SOFT_MOTION.closeMs + 300));
    assertAtRest(page, false);
});

for (const [name, options] of [['reduced motion', { isMotionReduced: true }], ['an old browser', { hasAnimations: false }]]) {
    test(`${name}: everything opens and closes at once`, (context) => {
        const page = createPage(context, options);
        page.summary.click();
        assertAtRest(page, true);
        page.summary.click();
        assertAtRest(page, false);
        const box = page.document.getElementById('box');
        const slide = { control: box.previousElementSibling, setShown: (isShown) => { box.hidden = !isShown; } };
        slideBox(box, true, slide);
        assert.equal(box.hidden, false);
        slideBox(box, false, slide);
        assert.equal(box.hidden, true);
        enterSoftly(box);
        assert.equal(page.animations.length, 0);
    });
}

test('the gap around a box opens together with the box', (context) => {
    const page = createPage(context);
    const box = page.document.getElementById('box');
    slideBox(box, true, { control: box.previousElementSibling, setShown: (isShown) => { box.hidden = !isShown; } });
    assert.equal(box.hidden, false);
    assert.deepEqual(page.animations[0].frames[0], { height: '0px', opacity: '0', marginTop: '-8px' });
});

test('new content holds no style once it came in, and only its last entrance runs', (context) => {
    const page = createPage(context);
    const box = page.document.getElementById('box');
    enterSoftly(box);
    enterSoftly(box);
    assert.deepEqual(page.animations.map(({ isCancelled }) => isCancelled), [true, false]);
    assert.equal(page.animations[1].options.fill, undefined);
    assert.equal(box.hasAttribute('style'), false);
});

test('heavy work waits for an entrance, and only for an entrance', async (context) => {
    const page = createPage(context);
    const box = page.document.getElementById('box');
    const measure = async () => {
        const startedAt = performance.now();
        await waitForEntrance(box);
        return performance.now() - startedAt;
    };
    assert.ok(await measure() < SOFT_MOTION.enterMs / 2);
    enterSoftly(box);
    assert.ok(await measure() >= SOFT_MOTION.enterMs - 5);
    page.animations[0].playState = 'finished';
    assert.ok(await measure() < SOFT_MOTION.enterMs / 2);
});
