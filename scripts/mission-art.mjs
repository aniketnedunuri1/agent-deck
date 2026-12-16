// A small tile village. Door coordinates also define the walking routes in Missions.
import sharp from "sharp";
const width=400,height=150,pixels=Buffer.alloc(width*height*3);
let seed=421;
const rand=n=>Math.floor((seed=seed*16807%2147483647)*n/2147483647);
function rect(x,y,w,h,c) {
  for(let i=Math.max(0,y);i<Math.min(height,y+h);i++)
    for(let j=Math.max(0,x);j<Math.min(width,x+w);j++) pixels.writeUIntBE(c,(i*width+j)*3,3);
}
function oval(x,y,w,h,c) {
  for(let i=-h;i<=h;i++) {
    const r=Math.round(Math.sqrt(1-i*i/(h*h))*w);
    rect(x-r,y+i,2*r+1,1,c);
  }
}
const ink=0x393350;
rect(0,0,width,height,0x94d46d);
for(let i=0;i<250;i++) oval(rand(width),rand(height),rand(13)+2,rand(5)+1,[0x9bdb70,0x87ce67,0xa8dd71][rand(3)]);
for(let i=0;i<2800;i++) {
  const x=rand(width),y=rand(height);
  rect(x,y,2,1,rand(2)?0xc2ed76:0x6cb961);
  if(!rand(6)) {rect(x-1,y-1,1,1,0x51ab60);rect(x+2,y-2,1,2,0x69bc56);}
  if(!rand(18)) {
    rect(x,y,3,3,0x43965b);rect(x-1,y,4,2,[0xfff1ac,0xff91ad,0xf7faff][rand(3)]);rect(x,y,1,1,0xffb543);
  }
}
for(let y=0;y<height;y++) {
  const x=249+Math.round(Math.sin(y/19)*4)+Math.round(Math.sin(y/8)*2);
  [0x66b562,0xe1d98b,0x946951,0x4c80a8,0x67d5d8,0x43badd,0x459add].forEach((c,i)=>{
    const r=[21,18,16,15,14,12,9][i];
    rect(x-r,y,2*r,1,c);
  });
  if(rand(5)===0) rect(x+rand(18)-10,y,rand(6)+2,1,0xabf8f0);
}
const doors=[44,119,195,294,360];
for(const [r,c] of [[13,0x73ba60],[12,0xc19659],[11,0xf2cb7d],[9,0xffde95]]) {
  rect(0,102-r,width,r*2,c);
  for(const x of doors) rect(x-r+3,64,r*2-6,38,c);
}
for(let i=0;i<190;i++) rect(rand(width),93+rand(18),rand(3)+1,1,rand(2)?0xeeb972:0xffedaa);
rect(218,88,52,29,0x6b4b46);
for(let i=219;i<269;i+=5) {
  rect(i,89,4,26,0xc77a46);rect(i,90,3,21,0xf2ad5b);rect(i,92,1,13,0xffd782);
}
for(const y of [87,111]) {
  rect(216,y,56,5,ink);rect(217,y+1,54,2,0xe59a53);
  for(const x of [216,242,268]) {
    rect(x,y-3,5,9,ink);rect(x+1,y-2,3,7,0xb86d3e);rect(x+1,y-2,3,2,0xffdb87);
  }
}
function tree(x,y,pink=false) {
  oval(x,y,10,4,0x57a860);
  rect(x-3,y-10,7,11,ink);rect(x-2,y-8,3,8,0xae6846);
  const shades=pink?[0x673f6b,0xb25781,0xe6779a,0xffa2a9,0xffceba]:[0x225b53,0x258466,0x39a862,0x6bc454,0xa6df64];
  for(const [u,v,w,h] of [[0,-14,11,9],[-5,-15,7,6],[5,-15,7,6],[0,-22,9,8],[0,-27,6,5]]) {
    oval(x+u,y+v,w,h,shades[0]);oval(x+u,y+v-1,w-1,h-1,shades[1]);
    oval(x+u-1,y+v-2,w-2,h-2,shades[2]);oval(x+u-2,y+v-3,w-4,h-4,shades[3]);
    rect(x+u-3,y+v-4,3,2,shades[4]);
  }
}
function fence(x,y,n) {
  rect(x,y,n*8,4,ink);rect(x,y+1,n*8,2,0xfac478);
  for(let i=0;i<=n;i++) {
    rect(x+i*8,y-3,4,10,ink);rect(x+i*8+1,y-2,2,8,0xc9784d);rect(x+i*8+1,y-2,2,3,0xffe498);
  }
}
for(const y of [8,22,35]) for(let x=-5;x<420;x+=19) if(x<232||x>265) tree(x+rand(6),y+rand(6),rand(16)===0);
for(const x of [4,79,154,224,326,395]) {
  tree(x,53);tree(x+3,78,x===79||x===326);
}
function house(x,y,palette,tower) {
  const [dark,mid,light,shine]=palette;
  oval(x,y+1,27,6,0x65b460);
  rect(x-21,y-25,43,27,ink);rect(x-19,y-22,39,22,0xc67d51);
  rect(x-18,y-20,37,16,0xffe7ac);rect(x-18,y-20,37,4,0xeab16a);
  for(const u of [-14,9]) {
    rect(x+u-1,y-14,8,10,ink);rect(x+u,y-13,6,7,0x558ec1);
    rect(x+u,y-13,6,3,0x88e1ee);rect(x+u+2,y-13,1,7,ink);rect(x+u-2,y-6,10,2,0x974e40);
  }
  rect(x-6,y-14,13,16,ink);rect(x-5,y-13,11,14,0x9c5544);rect(x-4,y-12,9,11,0x463653);
  rect(x-7,y,15,3,0x986f62);rect(x-6,y,13,2,0xffedc0);
  rect(x+10,y-40,8,16,ink);rect(x+11,y-39,6,13,0xb56449);
  rect(x+9,y-41,10,4,ink);rect(x+10,y-40,8,2,0xffce7a);
  for(let i=0;i<20;i++) {
    const r=17+Math.floor(i/2);
    rect(x-r,y-37+i,2*r+1,1,ink);
    if(i>1&&i<18) rect(x-r+2,y-37+i,2*r-3,1,[dark,light,mid,mid][i%4]);
    if(i>1&&i<18) for(let j=-r+4+i%2;j<r-2;j+=7) rect(x+j,y-37+i,1,1,i%4?light:mid);
  }
  rect(x-16,y-35,33,2,shine);
  rect(x-24,y-20,49,2,dark);
  if(tower) {
    rect(x-8,y-44,17,21,ink);rect(x-7,y-43,15,19,0xffdc91);
    for(let i=0;i<12;i++) {rect(x-i,y-54+i,i*2+1,1,ink);if(i>2)rect(x-i+2,y-54+i,i*2-3,1,mid);}
  }
  const h=y-(tower?34:22);
  oval(x,h,7,7,ink);oval(x,h,6,6,shine);oval(x,h,5,5,dark);
  rect(x-1,h-3,3,7,0xfff7be);rect(x-3,h-1,7,3,0xfff7be);
}
const roofs=[[0x7b344e,0xe95a54,0xff8362,0xffc171],[0x333f84,0x4579d3,0x5faaff,0xafefff],[0x804036,0xe88738,0xffb842,0xffe296],[0x165563,0x25a490,0x63d69b,0xc2f4b5],[0x58377b,0x9060c0,0xc288e2,0xffbeff]];
doors.forEach((x,i)=>house(x,68,roofs[i],i===0||i===4));
for(const x of [6,84,146,313,368]) fence(x,125,4);
for(const y of [154,170]) for(let x=0;x<412;x+=18) if(x<231||x>273) tree(x,y+rand(7),rand(9)===0);
for(const x of [10,63,171,285,389]) tree(x,140,x===63||x===285);
// A duck and its duckling upstream of the bridge.
function duck(x,y,size,feathers) {
  rect(x-size-3,y+1,size*2+6,1,0xabf8f0);
  rect(x-size,y-2,size*2,3,ink);
  rect(x-size+1,y-3,size*2-2,3,feathers);
  rect(x+size-3,y-5,4,5,ink);
  rect(x+size-3,y-6,3,5,feathers);
  rect(x+size-1,y-5,1,1,ink);
  rect(x+size,y-4,2,1,0xffa436);
}
duck(257,38,5,0xfff9df);
duck(245,44,3,0xffdf63);
for(const [x,y] of [[242,15],[247,20],[239,68],[256,131],[250,137]]) {
  oval(x,y,4,2,0x237f79);
  oval(x,y-1,3,1,0x94d46d);
  rect(x-1,y-3,3,2,0xff91ad);
  rect(x,y-4,1,2,0xfff1ac);
}
// Lanterns on the upstream bridge posts leave the walking lane clear.
for(const x of [218,270]) {
  rect(x-1,72,3,13,ink);
  rect(x-3,75,7,8,ink);
  rect(x-4,74,9,2,ink);
  rect(x-2,76,5,5,0xffac43);
  rect(x-1,76,3,4,0xfff7be);
}
await sharp(pixels,{raw:{width,height,channels:3}}).png().toFile("public/mission-village.png");
