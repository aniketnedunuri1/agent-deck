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

test("all stations have distinct people and work tools",()=>{
  const people = new Set();
  const tools = new Set();
  for (let station=0; station<5; station++) {
    people.add(sprite(station,"idle"));
    const work = sprite(station,"work");
    tools.add(work.match(/class="vc-prop">(.+?)<\/g>/)[1]);
    assert.doesNotMatch(sprite(station,"wait"),/vc-prop/);
  }
  assert.equal(people.size,5);
  assert.equal(tools.size,5);
});

test("direction, load and movement survive paused rendering",()=>{
  for (let station=0; station<5; station++) {
    for (const pose of ["idle","wait","walk","carry","work"]) {
      const views = new Set();
      for (const direction of ["ne","nw","se","sw"]) {
        const svg = sprite(station,pose,direction,true);
        assert.match(svg,/aria-hidden="true"/);
        assert.match(svg,/data-paused="true"/);
        assert.equal(svg.includes('data-moving="true"'),["walk","carry"].includes(pose));
        assert.equal(svg.includes("vc-prop"),["carry","work"].includes(pose));
        assert.equal(svg.includes("translate(24 0) scale(-1 1)"),direction.endsWith("w"));
        views.add(svg);
      }
      assert.equal(views.size,4);
    }
  }
});

test("boots end at the baseline and all sprite pixels use defined inks",()=>{
  for (let station=0; station<5; station++) {
    for (const pose of ["idle","wait","walk","carry","work"]) {
      const svg = sprite(station,pose);
      assert.match(svg,/viewBox="0 0 24 24"/);
      assert.doesNotMatch(svg,/<path (?!fill="#[a-f0-9]{6}")/i);
      for (const side of ["a","b"]) {
        const boot = svg.match(new RegExp('class="vc-step-'+side+'">(.+?)</g>'))[1];
        assert.match(boot,/M0 23h5v1h-5z/);
      }
    }
  }
});
