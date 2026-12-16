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

// s/t skin and shadow, h/r hair and highlight, c/d coat and shade, a trim.
function outfit(
  [s,t,h,r,c,d,a]: string[], hat: string, shirt: string, tool: string, rearHat = hat,
) {
  const palette = { ...inks, s,t,h,r,c,d,a };
  const draw = (x:number, y:number, art:string) => pixels(palette,x,y,art);
  return {
    hat: draw(4, 1, hat),
    rearHat: draw(4, 1, rearHat),
    face: draw(5, 6, `
      .kkkkkkkkkkkk.
      khhrrhhhhhhhtk
      khhhhttssstssk
      khhhtssssssssk
      ktshsssksskssk
      ktttsttksskssk
      .kkhtsssssssk.
      ...ktttttttk..
      ....kkkkkkk...
    `),
    back: draw(5, 6, `
      .kkkkkkkkkkkk.
      khhrrrrrrrrhhk
      khrhhhhhhhhrhk
      khhhhhhhhhhhhk
      khhhhhhhhhhhhk
      khhhhhhhhhhhtk
      .khhhhhhhhkkk.
      ..kkhhhhhhk...
      ....kkkkkk....
    `),
    shirt: draw(7, 13, shirt),
    jacket: draw(7, 13, `
      ..kkkkkk..
      .kdaaaack.
      kdcaaaacck
      kdccccccdk
      kdccccccdk
      kddddddddk
      kbbbbbggbk
      .kkkkkkkk.
    `),
    boot: draw(0, 19, `
      .kkk.
      kdddk
      kbbbk
      kbgbk
      kkkkk
    `),
    arm: draw(0, 15, `
      .kk.
      kcck
      kdck
      kssk
      kttk
      .kk.
    `),
    folded: draw(6, 16, `
      .kk......kk.
      kcckkkkkkcck
      kdcccsstccdk
      .kdddttdddk.
      ..kkkkkkkk..
    `),
    grip: draw(15, 17, `
      .kkkk.
      kdcssk
      kddttk
      .kkkk.
    `),
    tool: draw(16, 10, tool),
  };
}

const crew = [
  // Planner — beret, scarf and rolled blueprints.
  outfit(["#f9bd86","#cb795c","#482b41","#90485b","#425cb5","#283477","#ff8267"], `
    .......kk.......
    ....kkkggkkk....
    ..kkwwcccccakk..
    .kwwcccccccccck.
    kccccccccccccck.
    kccddddddddddk..
    .kkkddddddggk...
    ....kkkkkkkk....
  `, `
    ..kkkkkk..
    .kdaaaaak.
    kdcaawwack
    kdcaawccdk
    kdcagcccdk
    kdcdgcccdk
    kddddddddk
    .kkkkkkkk.
  `, `
    ..kkkk..
    .kwwwlk.
    .klmmmk.
    .klwwlk.
    .klllmk.
    .klwwlk.
    .klllmk.
    .kwwwlk.
    ..kkkk..
  `),
  // First workshop — ribbed hard hat, overalls and mallet.
  outfit(["#c57b50","#944438","#392533","#704235","#2968a1","#253a63","#ef752f"], `
    ......kkkk......
    ....kkwgggkk....
    ...kwgwggagak...
    ..kwggwggagaak..
    ..kggggggagagk..
    .kggggggggggggk.
    .kaaaaaaaaaaaakk
    ..kkkkkkkkkkkkkk
  `, `
    ..kkkkkk..
    .kcaawwck.
    kacaaaacak
    kaggcccggk
    kdccwwwcck
    kdccdddcck
    kbbbbbggbk
    .kkkkkkkk.
  `, `
    .kkkkkk.
    kwllllmk
    kmmmmmmk
    .kkggkk.
    ..kbk...
    ..kbk...
    ..kbk...
    ..kbk...
    ..kkk...
  `),
  // Second workshop — copper curls, welding goggles and spanner.
  outfit(["#ffcc95","#da8656","#82383e","#eb6b39","#23aea5","#205376","#ffd65c"], `
    ..kk..kkk..kk...
    .krrkkrrrkkrrk..
    krrhrwrrrrhrrhk.
    khrhrrrrrrrhrhk.
    .khkkkkkkkkkkk..
    kkkkwllkkkwllk..
    khkkllmkkkllmk..
    .kkkmmmkkkmmmk..
    ....kkk...kkk...
  `, `
    ..kkkkkk..
    .kccawwck.
    kdcwwwccck
    kdccwccbdk
    kdcccbbcdk
    kdcbbgcdck
    kbbggbbbbk
    .kkkkkkkk.
  `, `
    ..kk..kk
    .klkkklk
    .kllllmk
    ..kllmk.
    ..klmk..
    ..klmk..
    ..klmk..
    ..kmk...
    ..kkk...
  `, `
    ..kk..kkk..kk...
    .krrkkrrrkkrrk..
    krrhrwrrrrhrrhk.
    khrhrrrrrrrhrhk.
    .khhhhhhhhhhhk..
    .kkkkkkkkkkkkk..
    .kdddddggddddk..
    .kkkkkkkkkkkkk..
  `),
  // QA — twin buns, lab coat and inspection lens.
  outfit(["#ad6045","#7f4338","#362538","#674061","#fff7df","#7297a8","#69e3aa"], `
    .kkk........kkk.
    krrhk.kkkk.krrhk
    krhhkkaaaakrhhhk
    khhakrrrrhhkahhk
    .kkkrrrrhhhhkkk.
    ..khhrhhhhhhhk..
    ..khhhhhhhhhhk..
    ..khhhkkhhkkhk..
  `, `
    ..kkkkkk..
    .kcaaaack.
    kdcwaawcck
    kdcwakkcck
    kdcckcaack
    kdcckcccdk
    kdddkddddk
    .kkkkkkkk.
  `, `
    ..kkkk..
    .kwllmk.
    kwlwwwmk
    klwwllmk
    .kllmmk.
    ..kggk..
    ..kbk...
    .kbk....
    .kkk....
  `),
  // Reviewer — silver sweep, gold vest and leather folio.
  outfit(["#e69d70","#b8634d","#878296","#efe2c6","#9358ae","#523668","#fbae48"], `
    .........kkk....
    ......kkkrrk.k..
    ....kkwwrrrkkk..
    ...kwwrrrrrrrk..
    ..kwrrrrrrrhhk..
    .kwrrrhhhhhhhk..
    .khrrhhhkkhhhk..
    .khhhhkk..kkk...
    .khhhk..........
  `, `
    ..kkkkkk..
    .kccwwwck.
    kdcaawkack
    kdccakaack
    kdccagacdk
    kdccagacdk
    kddddddddk
    .kkkkkkkk.
  `, `
    .kkkkkk.
    kwtttttk
    kgbbbbbk
    kgbgggbk
    kgbbbbbk
    kgbgggbk
    kgbbbbbk
    kwwwwwwk
    .kkkkkk.
  `),
];

export function VillageCharacter({
  station, pose, direction = "se", size = 48, paused = false,
}: VillageCharacterProps) {
  const person = crew[station];
  const away = direction.startsWith("n");
  const moving = pose === "walk" || pose === "carry";
  const held = pose === "carry" ? parcel : pose === "work" ? person.tool : null;
  const prop = held && <g className="vc-prop">{held}{person.grip}</g>;

  return (
    <svg aria-hidden="true" focusable="false" className="village-character"
      data-pose={pose} data-paused={paused} data-moving={moving}
      width={size} height={size} viewBox="0 0 24 24" shapeRendering="crispEdges">
      <path fill="#281c38" opacity=".32" d="M5 22h14v1h2v1h-2v1H5v-1H3v-1h2z" />
      <g transform={direction.endsWith("w") ? "translate(24 0) scale(-1 1)" : undefined}>
        <g className="vc-step-a"><g transform="translate(7 0)">{person.boot}</g></g>
        <g className="vc-step-b"><g transform="translate(12 0)">{person.boot}</g></g>
        <g className="vc-body">
          {away && prop}
          {away ? person.jacket : person.shirt}
          {pose !== "wait" && <>
            <g className="vc-swing"><g transform="translate(5 0)">{person.arm}</g></g>
            {!held && <g transform="translate(15 0)">{person.arm}</g>}
          </>}
          <g className="vc-head">
            {away ? person.back : person.face}
            {away ? person.rearHat : person.hat}
          </g>
          {pose === "wait" && person.folded}
          {!away && prop}
        </g>
      </g>
    </svg>
  );
}
