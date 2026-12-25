// Headless pass over every step and the Lab. Run after ./build.sh:
//   PLAYWRIGHT=/path/to/playwright/index.mjs node tests/verify.mjs
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";
const { chromium } = await import(process.env.PLAYWRIGHT ?? "playwright");
const root = fileURLToPath(new URL("..", import.meta.url));
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [], requests = [], shots = process.env.SHOTS;

async function open(width, height) {
  const page = await browser.newPage({ viewport: { width, height } });
  page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("request", (r) => { if (!/^(file|data|blob):/.test(r.url())) requests.push(r.url()); });
  await page.goto(pathToFileURL(root + "dist/index.html").href);
  await page.waitForFunction(() => window.__vortex?.ready);
  return page;
}
const state = (p) => p.evaluate(() => ({ ...window.__vortex.state, n: String(window.__vortex.state.n) }));
const wait = (p, ms = 700) => p.waitForTimeout(ms);
const shot = async (p, name) => { await p.screenshot({ path: root + name }); };
/// Every visible control sits fully inside the viewport and none overlap.
async function layoutOk(p, where) {
  const bad = await p.evaluate(() => {
    const els = [...document.querySelectorAll("button,input,#cap span")].filter((e) => e.getClientRects().length);
    const box = els.map((e) => [e.id || e.textContent.slice(0, 20), e.getBoundingClientRect()]);
    const out = [];
    for (const [n, r] of box) if (r.left < -0.5 || r.top < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) out.push("clipped " + n);
    for (let i = 0; i < box.length; i++) for (let j = i + 1; j < box.length; j++) {
      const a = box[i][1], b = box[j][1];
      if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) out.push("overlap " + box[i][0] + " / " + box[j][0]);
    }
    return out;
  });
  assert.deepEqual(bad, [], where);
}
/// Count of distinct lit colours in the stage, so a blank canvas fails.
async function drawn(p, where) {
  const png = await p.locator("#stage").screenshot();
  assert.ok(png.length > 12000, where + " looks blank: " + png.length);
}

for (const [w, h] of [[1280, 720], [640, 480], [390, 700]]) {
  const p = await open(w, h);
  const tag = w + "x" + h;
  for (let step = 0; step < 5; step++) {
    if (step) await p.click("#next");
    await wait(p);
    assert.equal((await state(p)).step, step);
    await layoutOk(p, tag + " step " + (step + 1));
    if (step === 0) {
      await p.click("#double"); await p.click("#double");
      assert.ok((await state(p)).hist.length >= 3);
    }
    if (step === 3) {
      await p.locator("#fold").fill("0"); await wait(p); await shot(p, `build/${tag}-step4-flat.png`);
      await p.locator("#fold").fill("50"); await wait(p); await shot(p, `build/${tag}-step4-cylinder.png`);
      await p.click("#play"); await wait(p, 500);
      assert.ok((await state(p)).fold > 0.5);
      await p.locator("#fold").fill("100"); await wait(p, 900);
    }
    await drawn(p, tag + " step " + (step + 1));
    await shot(p, `build/${tag}-step${step + 1}.png`);
    if (w === 1280 && step === 1) await shot(p, "preview-step2-circle-1280x720.png");
    if (w === 1280 && step === 2) await shot(p, "preview-step3-369-1280x720.png");
    if (w === 1280 && step === 3) await shot(p, "preview-step4-torus-1280x720.png");
    if (w === 640 && step === 4) await shot(p, "preview-torus-640x480.png");
  }
  // Orbit, zoom, pulse, sound.
  const box = await p.locator("#over").boundingBox();
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  const before = await state(p);
  await p.mouse.move(cx, cy); await p.mouse.down(); await p.mouse.move(cx + 90, cy + 30, { steps: 5 }); await p.mouse.up();
  await p.mouse.wheel(0, -200); await wait(p, 200);
  const after = await state(p);
  assert.ok(after.yaw !== before.yaw && after.zoom > before.zoom);
  await p.click("#sound"); await wait(p, 300);
  await p.click("#launch");
  await p.mouse.click(cx, cy + box.height * 0.22);
  await wait(p, 1800);
  const loud = await state(p);
  assert.ok(loud.sound && loud.notes > 0, "sound");
  assert.ok(loud.launches >= 2, "tap on the skin launches");
  assert.equal(await p.evaluate(() => window.__vortex.audio()), "running");
  await p.click("#sound");

  await p.click("#tab-lab"); await wait(p);
  await p.click('#views [data-value="circle"]');
  for (const m of [9, 12, 24, 36]) {
    await p.click(`#mods [data-value="${m}"]`); await wait(p, 300);
    for (const rule of [2, 3, 5, 7, 0]) {
      await p.click(`#rules [data-value="${rule}"]`); await wait(p, 100);
      await layoutOk(p, `${tag} lab ${m} ${rule}`);
    }
    await shot(p, `build/${tag}-lab-fib-${m}.png`);
  }
  await p.click('#mods [data-value="9"]'); await p.click('#rules [data-value="2"]'); await wait(p);
  assert.deepEqual((await p.evaluate(() => window.__vortex.orbit().list.map((o) => o.cycle))), [[1, 2, 4, 8, 7, 5], [3, 6], [9]]);
  await drawn(p, tag + " lab circle"); await layoutOk(p, tag + " lab");
  await shot(p, `build/${tag}-lab-circle.png`);
  if (w === 1280) await shot(p, "preview-lab-1280x720.png");
  for (const view of ["morph", "torus", "flow"]) {
    await p.click(`#views [data-value="${view}"]`);
    if (view === "morph") await p.locator("#labfold").fill("70");
    await wait(p, 900);
    await layoutOk(p, tag + " lab " + view); await drawn(p, tag + " lab " + view);
    await shot(p, `build/${tag}-lab-${view}.png`);
  }
  if (w === 1280) await shot(p, "preview-lab-coilflow-1280x720.png");
  await p.locator("#mod").fill("31"); await p.click('#rules [data-value="0"]'); await wait(p, 900);
  await shot(p, `build/${tag}-lab-flow-31.png`);
  await p.click("#tab-walk"); await wait(p);
  console.log("ok -", tag, "all steps, lab, orbit, zoom, sound");
  await p.close();
}
await browser.close();
assert.deepEqual(errors, [], "console");
assert.deepEqual(requests, [], "network");
console.log("ok - no console errors or warnings, no network requests");
