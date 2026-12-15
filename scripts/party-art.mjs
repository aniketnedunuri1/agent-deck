// Generate the handheld-style skyline and original party sprites at native pixel resolution.
import { writeFile } from "node:fs/promises";
import sharp from "sharp";

let seed = 731;
const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
const width = 480, height = 56;
const sky = Buffer.alloc(width * height * 3);
function dot(x,y,color) {
  if (x>=0 && x<width && y>=0 && y<height) sky.writeUIntBE(color,(y*width+x)*3,3);
}
for (let x=0;x<width;x++) {
  for (let y=0;y<height;y++) {
    const dy = y - 30;
    const dx = x - 306;
    const palette = [0x5754af,0x7466c7,0x9074d3,0xb587db,0xdf97cd,0xffabb7,0xffc59f,0xffdfa0];
    dot(x,y, dx*dx+dy*dy<169 ? 0xffefb1 : palette[Math.min(7,Math.floor(y/5.5))]);
  }
}
for(let n=0;n<85;n++) {
  const x=Math.floor(random()*width), y=Math.floor(random()*23);
  dot(x,y,0xfff5de);
  if(n%9===0) for(const d of [-1,1]) {dot(x+d,y,0xf8cfff);dot(x,y+d,0xf8cfff)}
}
for(let n=0;n<22;n++) {
  const x=Math.floor(random()*width), y=Math.floor(random()*17)+14;
  for(let j=0;j<4;j++) {
    const a=Math.floor(3+random()*18);
    for(let i=-a;i<a;i++) dot(x+i,y+j,j===3?0xffc1b7:0xf6a6c4);
  }
}
for (let k=0;k<3;k++) {
  const ridge=[0x9264ab,0x59498e,0x322e65][k];
  for(let x=0;x<width;x++){
    const base=Math.round(31+8*k+5*Math.sin(x/16+k*3)+3*Math.cos(x/9)+random()*1.8);
    for(let y=base;y<height;y++) dot(x,y,ridge);
    if(k && random()<.25){
      const h=Math.floor(3+random()*(k===2?19:7));
      for(let i=0;i<h;i++){
        const r=Math.floor(i*.21*(1-(i%4)*.11));
        for(let j=-r;j<=r;j++) dot(x+j,base-h+i+1,ridge);
      }
    }
  }
}
await sharp(sky,{raw:{width,height,channels:3}}).png().toFile('public/party.png');

const designs=[
[["ffad42","ef6039","ffe16a"],`
   ##        ##
   #o#      #o#
   #so######os#
  #ssohhhooooss#
  #sohoooooooos#
 #ooooooooooooos#
 #ooo##oooo##oos#
 #ooo#wowwo#woos#
 #ooppww##wwppos#
  #soowwwwwwoos#  ##
   #ssowwwwoss#  #h#
   #ooswwwwsoo###oo#
   #soowwwwsoossss#
  #ooss####ssoo###
   ####    ####`],
[["47d5c3","2187af","b3fff0"],`
         ###
      ###hh#  ##
     #ohho####o#
      ##oo#hoo#
     ###osso##
   ##hhoooooss##
  #ohooooooooss#
 #ooowoooooowoos#
 #ooo##oooo##oos#
 #ooo##oooo##oos#
 #ooppoo##ooppso#
  #soowwwwwwoss#
 #ooswwwwwwwwsoo#
  ##oswwwwwwso##
   #sssooooss#
  #oos######soo#
   ###      ###`],
[["b18bff","7853c7","e4caff"],`
      ##    ##
     #ho#  #oh#
     #oo####oo#
   ##ohhhooooos##
  #oohhooooooooss#
 #ooossssssssssoo#
 #oos##########so#
 #os##hh####hh##s#
 #os##hh####hh##s#
 #oos##########so#
  #sooossssssoos#
   #ssooohoooss#
  #oossohhhossoo#
 #os##ssohosss##s#
  ## #ssssssss# ##
      ########`],
[["ff90ac","db507f","ffd4d5"],`
    ###     ###
   #oho#   #oho#
   #owo#   #owo#
   #owo#   #owo#
   #oso#####oso#
  #oohhhhoooooss#
 #oohoooooooooos#
 #ooo##oooo##ooos#
 #ooo##oooo##ooos#
 #ooppww##wwppoos#
  #soowwwwwwooos#
   #ooswwwwsooos##
   #soowwwwsoos#ww#
    #sswwwwsss##w#
   #ooo####ooo###
    ###    ###`],
[["84baff","486dd1","d0efff"],`
          ###
        ##hh#
       #oos#
     ##oooos###
   ##ohhhooooss#
  #oohooooooooos#
 #oooo##oooo##os#
 #oooo##oooo##os#
 #oooppoyyyyppos#
 #soooowwyywwos#
  #ssowwwwwwws#
  #ooswwwwwwwo#
 #oooswwwwwwsoo#
 #sssoswwwwsoss#
  ####ssssss###
   #yy######yy#
    ##      ##`],
[["91da55","4aa668","cdff8c"],`
    ####    ####
   #hhho#  #hhho#
  #owwwwo##owwwwo#
  #ow##woooow##wo#
  #ow##woooow##wo#
 #ooowwoooooowwoos#
 #ooppoo####ooppos#
  #soowwwwwwwwoss#
   #swwwwwwwwwws#
  ##owwwwwwwwwwo##
 #ooswoowwwwoowsso#
 #ssoos#wwww#sooss#
  ##oss######sso##
    ###      ###`],
[["ff6157","c83256","ffad7b"],`
        ####
      ##hhho##
     #hhwwwooo#
    #howwwwoooo#
   #hhoowoooowoo#
  #owwoooooowwwoo#
 #owwwwoooooowwoos#
 #oooooowwwoooooos#
 #sssoooooooosssss#
  ################
     #wwwwwwww#
     #w##ww##w#
     #w##ww##w#
    #wppw##wppw#
    #wwwwwwwwww#
     #ww######w#
      ##     ##`],
[["ffca46","ed8929","fff49e"],`
      ##    ##
       #    #
   ### ###### ###
  #whh#hhhooo#hhw#
 #wwh#hoooooos#hww#
 #ww#ooooooooos#ww#
  ##oo##oooo##os##
  #ooo##oooo##oos#
  #ooppow##wpposs#
   #soooooooooss#
    ############
   #oohoooooooso#
   #ss########ss#
    ##ooooooss##
      ###ss###
         ##`],
[["b67be5","6747a8","edb7ff"],`
     ##      ##
     #o#    #o#
     #ho####oh#
     #oohhhooo#
 ## #ohhoooooos# ##
#os#oo##oooo##os#so#
#oosoo##oooo##osoos#
#ososppwwwwwwppsoso#
#osoosww#ww#wwsooso#
#ss##sowwwwwwos##ss#
 ## #soowwwwoos# ##
     #ssooooss#
      ##ssss##
      #yy##yy#
       ##  ##`],
[["69cff8","6178ca","c6f5ff"],`
        ####
     ###hhho###
    #hhoooooooo#
   #hoooooooooss#
  #hoo##oooo##oss#
  #ooo##oooo##oos#
  #ooppow##wppoos#
 #soooooooooooooss#
 #ssooooooooooosss#
  ##ssssssssssss##
   #oo##oo##oo##
   #os##os##os# ##
  #os# #os# #os#ho#
 #oo#  #oo#  #ooo#
  ##    ##    ###`],
[["bd784b","854459","ffbb66"],`
    ###      ###
   #hho#    #ohh#
  #owwo######owwo#
  #owoohhhhoooowo#
   #oohoooooooos#
  #oo##oooooo##os#
  #oo##wwwwww##os#
  #oppwww##wwwpps#
   #oowwwwwwwwos#
    #ssowwwwoss#
   #oyooswwsooyo#
   #ooyyyyyyyyoo#
    #oyyyyyyyyo#
   #soo######oos#
    ###      ###`],
[["ff9fbf","d25bae","ffdbf1"],`
       ##  ##
   ## #ho##oh# ##
  #ho##oooooo##oh#
  #ooss######ssoo#
   ##ohhhhooooos#
  #oo##oooooo##os##
##hoo##oooooo##osoh#
#oooppwww##wwwppooo#
 ##soowwwwwwwwoos##
 #hossoooooooossso#
  ## #sswwwwss# ##
   ##ooowwwwsoo##
  #osooowwwwsooso#
  #ss##ssssss##ss#
   ##  ######  ##`]
];
for(const [i,[colors,pattern]] of designs.entries()){
  const palette={o:colors[0],s:colors[1],h:colors[2],"#":"211e3d",p:"ff6474",w:"fff8e7",y:"ffbd36"};
  const lines=pattern.slice(1).split('\n');
  if (lines.length > 21 || lines.some(line => line.length > 22)) throw new Error("Oversized companion " + i);
  const pixels=Buffer.alloc(24*24*4);
  lines.forEach((line,y)=>[...line].forEach((c,x)=>{
    if(c !== " " && !palette[c]) throw new Error("Unexpected pixel " + c);
    if(palette[c]) pixels.writeUInt32BE(parseInt(palette[c]+'ff',16),((21-lines.length+y)*24+x+2)*4);
  }));
  await sharp(pixels,{raw:{width:24,height:24,channels:4}}).png().toFile('public/companion-'+i+'.png');
}
await writeFile("src/lib/companions.json", JSON.stringify(designs.map((_, i) => `/companion-${i}.png`), null, 2) + "\n");
