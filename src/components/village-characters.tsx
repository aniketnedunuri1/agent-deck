import "./village-characters.css";

export type VillageCharacterProps = {
  /** Index in villageStations, independent of the job number. */
  station: number;
  pose: "idle" | "walk" | "carry" | "work" | "wait";
  direction?: "ne" | "nw" | "se" | "sw";
  paused?: boolean;
  size?: number;
};

// Compile each layer once. Join adjacent pixels into runs, then batch by ink.
function pixels(colors: Record<string, string>, x: number, y: number, art: string) {
  const paths = new Map<string, string>();
  for (const row of art.trim().split(/\s+/)) {
    for (let i = 0; i < row.length;) {
      let end = i + 1;
      while (row[end] === row[i]) end++;
      if (row[i] !== ".") {
        const fill = colors[row[i]];
        paths.set(fill, (paths.get(fill) ?? "") + `M${x+i} ${y}h${end-i}v1h-${end-i}z`);
      }
      i = end;
    }
    y++;
  }
  return [...paths].map(([fill, d]) => <path key={fill} fill={fill} d={d} />);
}

const inks = {
  k:"#251e35", w:"#fff6d9", g:"#ffbd45", b:"#704235", m:"#7290a9", l:"#b4eaf0",
};

const parcel = pixels(inks, 14, 12, `
  .kkkkkkkk.
  kwwggwwggk
  kggwwggbbk
  kggwwggbbk
  kggggggbbk
  kbbbbbbbbk
  .kkkkkkkk.
`);

const base = { k:"#231933", w:"#fff9da", g:"#ffcd45", r:"#f36454", b:"#924363", p:"#ff94af" };
const roster = [
  ["Orbi", "#e7b2ff", "#a267e8", "#6443ad"],
  ["Cinderfin", "#ffaf59", "#fa5735", "#a42b45"],
  ["Craglet", "#c4dfdb", "#6995a5", "#465075"],
  ["Zipbud", "#fff58e", "#ffce39", "#dd7833"],
  ["Vellum", "#a1f5ee", "#40b5c4", "#3863a0"],
];

const art = [
`
..........kkk
.........kgwgk
........kgwwggk
.........kgggk
..........kkk
..kk...............kk
..kak...kkkkkkk...kak
..kaakkkwaaaaaakkkack
...kaawwaaaaaaaaacck
...kmaaaawpppwaaamck
....kmaaaappaaaaamk
....kmaakkaaaakkaak
....kmapkwkaaakwkpk
....kmaakkkaakkkamk
..kkkmppaaaakaaapmkkk
.kwaakmmaaaaaaaamkwaak
..kmmmkmmmmmmmmmkmmmk
...kkk.kcccgccck.kkk
......kmccgwgccmk
.....kmmckkgkkcmmk
......kkk..k..kkk
`,
`
...........kk
.......kk.kgk..kk
.......kgkkgkkkgk
.....kkkgaaaaaagkk
......kraawwwaaaamk
....kkmraaaaaaammmk
.....krmmaaaaaaaammkk
....krrmmaaakkkmaaaak
.....kkmmmamkwkmaaakk
......krmmpmkkkmaaaak
.......kkmmmawwwwwwk
...kk..kcmrmmgggggk
..kamkkkcmmawwwwgk
..kmamccmmmawwwwgmk
...kmmmmmrmmkwwwgkk
...kcmccmrmmkwwwgk
.k..kcccmkmmkwwggk
.kmkkccmmckkcgggk
..kmmccmmmccmccmk
...kkkkcccccccck
.......kkk..kkk
`,
`
.......kkk....kk
......kggk..kkgk
......kgwkkkgwgk
.....kkkgaaaagkkk
....kwaaaaaaaammmk
....kaammmmmmmmcck
...kammkkkkkkkkkcck
...kamkkggkkkggkkck
....kckkggkkkggkkk
..kkkcckkkkkkkkcckkk
.kwaakmmmaaaammmkwaak
kaaaamkccmmmmcckaaaamk
kammackcccgcccckammack
kccmckmmkgwgkmmkccmcck
kammackmckgkcmmkammack
kaamackmcckcccmkaamack
kmmcckccccccccckmmccck
.kkkk.kkmmccmmk.kkkkk
........kkkkkk
`,
`
....kk.........kk
...kgk........kgk
..kagk.......kagk
.kagkkk.....kagkkk
.kkggk......kkggk
..kgk..kkkkkkkgk
..kk.kkwaaaaakk
....kwwaaaaaaamk
...kwaaaaaaaaaamk
..kmaaaakkaaaakkmk
..kmaaaakwkaaakwkk
..kmaarrkkkaakkkmk
..kmmarrwaakawrrmk
...kmmawwwwwwwmmk
....kccmwwwwmmck
..kkkgckkkkkkcgkk
.kwgkgcgwaamgcgwgk
..kkkgccgaagccgkk
....kmgccccccgmk
.....kkmmmmmmkk
.......kkkkkk
`,
`
.............kkkkkk
..........kkkaaaamk
.........kwaaaamkk
.......kkwaaaamk
......kwaaaaaamkk
.....kwaaaaaaaaamk
....kwaaammmmmmaamk
....kaammkkkkkkkmamk
...kammmkkkkkkkkkmmk
...kammkkkaakkkaakkmk
...kmmmkkkaakkkaakkmk
...kmmmkkkaakkkaakkmk
....kmmckkkkkkkkkcmk
....kcmcckkkkkkkccmk
...kmcccmccccccmccck
..kammmccggggggccmmmk
..kmamckbgwwkgwwgbkck
...kcckkbgwwkgwwgbkk
..kmmckkbgwwkgwwgbk
.kamccckbbbbbbbbbbk
..kkkccckkkkgkkkkk
.....kkk....k
`];

// Share the silhouette and crown rows, replacing faces and front details.
function rear(front: string, start: number, patch: string) {
  const rows = front.trim().split(/\s+/);
  const replacement = patch.trim().split(/\s+/);
  rows.splice(start, replacement.length, ...replacement);
  return rows.join(" ");
}

const backs = [
  rear(art[0], 9, `
    ...kmaaaaaaaaaaaamck
    ....kmaaaaaaaaaaamk
    ....kmaaaaaaaaammck
    ....kmmaaaaaaammmck
    ....kmmmaaaaammmmck
    ..kkkmmmmmmmmmmmcckkk
    .kwaakmmmmmccmmcckwaak
    ..kmmmkccccccccckmmmk
    ...kkk.kccccccck.kkk
    ......kmccmmmccmk
    .....kmmckkkkkcmmk
  `),
  rear(art[1], 7, `
    ....krrmmaaaaaaammmmk
    .....kkmmmaaaaammmcck
    ......krmmmmmmmmmccck
    .......kkmmmmmmcccck
    ...kk..kcmrmmccccck
    ..kamkkkcmmrmmmmck
    ..kmamccmmmrmmmmcck
    ...kmmmmmrmrrmmmcck
    ...kcmccmrmmrmmmck
    .k..kcccmkmmmmccck
    .kmkkccmmckkcccck
  `),
  rear(art[2], 6, `
    ...kammmaaammmmccck
    ...kammmmmmmmmccmck
    ....kcccccccccccck
    ..kkkccmmccccmmcckkk
    .kwaakmmmmmmmmmmkwaak
    kaaaamkccmmmmcckaaaamk
    kammackcccccccckammack
    kccmckmmkccckmmkccmcck
    kammackmcckccmmkammack
  `),
  rear(art[3], 9, `
    ..kmaaaaaaaaaaammk
    ..kmaaaaaaaaaammmk
    ..kmmaaaaaaaammmmk
    ..kmmmaaaaaammmmck
    ...kmmmmmmmmmmcck
    ....kccmmmmmmcck
    ..kkkgckkkkkkcgkk
    .kwgkgcgmmmmgcgwgk
    ..kkkgccmmmmccgkk
  `),
  rear(art[4], 7, `
    ....kaaaaaaaaaaamamk
    ...kamaaaaaaaaaaammk
    ...kammaaaaaaaaammmmk
    ...kmmmmaaaaaaammmmmk
    ...kmmmmmmmmmmmmmmcck
    ....kmmcmmmmmmmmccmk
    ....kcmcccccccccccmk
    ...kmcccmccccccmccck
    ..kammmccccccccccmmmk
    ..kmamccmmccccmmccmck
    ...kccmmmmmccmmmmmkk
    ..kmmccmmccmmccmmck
    .kamcccccccccccccck
  `),
];

const sprites = art.map((front, i) => {
  const [name, a, m, c] = roster[i];
  const ink = { ...base, a, m, c };
  const top = i === 2 ? 2 : 1;
  return {
    name,
    body: pixels(ink, 1, top, front),
    back: pixels(ink, 1, top, backs[i]),
    foot: pixels(ink, 0, 20, ".kkk. kmmmk kccck .kkk."),
  };
});

const flame = pixels(base, 0, 8, "..k.. .krk. .krkk krgrk krwgk .kgk. ..k..");
const sparks = pixels(base, 0, 0, ".g...................g. gwg.................gwg .g...................g.");

export function VillageCharacter({
  station, pose, direction = "se", size = 48, paused = false,
}: VillageCharacterProps) {
  const sprite = sprites[station];
  const moving = pose === "walk" || pose === "carry";
  const floating = station === 0 || station === 4;
  const away = direction.startsWith("n");
  const load = pose === "carry" && <g className="vc-prop" transform="translate(1 3)">{parcel}</g>;

  return (
    <svg className="village-character" aria-hidden="true" focusable="false"
      width={size} height={size} viewBox="0 0 24 24" shapeRendering="crispEdges"
      data-creature={sprite.name} data-moving={moving} data-paused={paused} data-pose={pose}>
      <path fill="#281c38" opacity=".36" d="M4 21h16v1h2v1h-2v1H4v-1H2v-1h2z" />
      <g transform={direction.endsWith("w") ? "translate(24 0) scale(-1 1)" : undefined}>
        {!floating && <>
          <g className="vc-step-a"><g transform="translate(7 0)">{sprite.foot}</g></g>
          <g className="vc-step-b"><g transform="translate(14 0)">{sprite.foot}</g></g>
        </>}
        <g className={floating ? "vc-hover" : "vc-body"}>
          {away && load}
          <g className="vc-head">
            {away ? sprite.back : sprite.body}
            {station === 1 && <g className="vc-flame">{flame}</g>}
            {(station === 3 || pose === "work") && <g className="vc-sparks">{sparks}</g>}
          </g>
          {!away && load}
        </g>
      </g>
    </svg>
  );
}
