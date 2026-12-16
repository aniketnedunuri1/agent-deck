import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

// Node's native type stripping doesn't handle JSX or stylesheet imports.
const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith("/village-characters.css")) {
      return { format:"module", shortCircuit:true, source:"" };
    }
    if (!url.endsWith("/village-characters.tsx")) return next(url,context);
    const { outputText } = ts.transpileModule(readFileSync(new URL(url),"utf8"), {
      compilerOptions: { jsx:ts.JsxEmit.ReactJSX, module:ts.ModuleKind.ESNext, target:ts.ScriptTarget.ES2020 },
    });
    return { format:"module", shortCircuit:true, source:outputText };
  },
});
const { VillageCharacter } = await import("../src/components/village-characters.tsx");
hooks.deregister();

function sprite(station, pose, direction, paused = false) {
  return renderToStaticMarkup(createElement(VillageCharacter,{ station,pose,direction,paused }));
}

// Digests of the approved front layers' [ink, path] pairs, excluding effects.
const cast = [
  ["Orbi", "0edd02a127d79c61"],
  ["Cinderfin", "85890abce1e70b6d"],
  ["Craglet", "c936c36dba2b052a"],
  ["Zipbud", "0347d2c52fdacf09"],
  ["Vellum", "68c0f3eafc244fce"],
];

function body(svg) {
  const layer = svg.split('class="vc-head">')[1].split(/<\/?g/)[0];
  return [...layer.matchAll(/<path fill="([^"]+)" d="([^"]+)"/g)].map(([, ink, path]) => [ink, path]);
}

test("stations retain the approved front pixels, palettes and creature effects", () => {
  for (const [station, [name, digest]] of cast.entries()) {
    const idle = sprite(station, "idle");
    assert.ok(idle.includes(`data-creature="${name}"`));
    assert.equal(createHash("sha256").update(JSON.stringify(body(idle))).digest("hex").slice(0,16), digest, name);
    assert.equal(idle.includes("vc-flame"), name === "Cinderfin");
    assert.equal(idle.includes("vc-sparks"), name === "Zipbud");
    assert.match(sprite(station, "work"), /vc-sparks/);
    assert.doesNotMatch(sprite(station, "wait"), /vc-prop/);
  }
});

test("direction, parcel layering and movement survive paused rendering", () => {
  for (const station of cast.keys()) {
    for (const pose of ["idle","wait","walk","carry","work"]) {
      const views = new Set();
      for (const direction of ["ne","nw","se","sw"]) {
        const svg = sprite(station,pose,direction,true);
        assert.match(svg,/aria-hidden="true"/);
        assert.match(svg,/data-paused="true"/);
        assert.ok(svg.includes(`data-pose="${pose}"`));
        assert.equal(svg.includes('data-moving="true"'),["walk","carry"].includes(pose));
        assert.equal(svg.includes("vc-prop"),pose === "carry");
        if (pose === "carry") {
          assert.match(svg, /class="vc-prop" transform="translate\(1 3\)"><path fill="#251e35"/);
          assert.equal(svg.indexOf("vc-prop") < svg.indexOf("vc-head"), direction.startsWith("n"));
        }
        assert.equal(svg.includes("translate(24 0) scale(-1 1)"),direction.endsWith("w"));
        assert.doesNotMatch(svg,/<path (?!fill="#[a-f0-9]{6}")/i);
        views.add(svg);
      }
      assert.equal(views.size,4);
      assert.notDeepEqual(body(sprite(station,pose,"ne")), body(sprite(station,pose,"se")));
    }
  }
});

test("grounded creatures step at the baseline while Orbi and Vellum hover", () => {
  for (const [station, [name]] of cast.entries()) {
    for (const pose of ["idle","wait","walk","carry","work"]) {
      const svg = sprite(station,pose);
      assert.match(svg,/viewBox="0 0 24 24"/);
      const floating = name === "Orbi" || name === "Vellum";
      assert.equal(svg.includes("vc-hover"), floating);
      if (floating) {
        assert.doesNotMatch(svg, /vc-step-/);
      } else {
        for (const side of ["a","b"]) {
          const foot = svg.match(new RegExp('class="vc-step-'+side+'">(.+?)</g>'))[1];
          assert.match(foot,/M1 23h3v1h-3z/);
        }
      }
    }
  }
});

test("stepped creature animations pause together and respect reduced motion", () => {
  const css = readFileSync(new URL("../src/components/village-characters.css", import.meta.url), "utf8");
  for (const effect of ["hover","stride","flicker","spark","nod","glance"]) {
    assert.ok(css.includes(`animation: vc-${effect} `));
  }
  for (const [rule] of css.matchAll(/animation: vc-[^;]+/g)) {
    assert.ok(rule.includes("steps(1)"), rule);
  }
  assert.match(css, /\.village-character\[data-paused="true"\][^{]* g\s*\{\s*animation-play-state: paused/);
  assert.match(css, /prefers-reduced-motion: reduce[^}]*\.village-character g\s*\{\s*animation: none !important/);
});
