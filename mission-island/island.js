import * as T from './node_modules/three/build/three.module.js'
const scene = new T.Scene(), camera = new T.OrthographicCamera(-1,1,1,-1,.1,100)
const renderer = new T.WebGLRenderer({antialias:true})
const canvas = renderer.domElement
document.body.append(canvas)
renderer.setPixelRatio(Math.min(devicePixelRatio,2))
renderer.shadowMap.enabled = true
renderer.shadowMap.type = T.PCFSoftShadowMap
scene.background = new T.Color(0xb3d7d8)
scene.add(new T.HemisphereLight(0xfffaff,0xffe0ca,1.85))
const sun = new T.DirectionalLight(0xfff0d8,2)
sun.position.set(-8,16,6)
sun.castShadow=true
Object.assign(sun.shadow.camera,{left:-15,right:15,top:14,bottom:-14})
sun.shadow.mapSize.set(2048,2048)
sun.shadow.normalBias=.02
scene.add(sun)
const cream=0xfff2cc, red=0xdb5034, dark=0x284354, wood=0xa76b48, grass=0x99bb68
const cube=new T.BoxGeometry(), materials=new Map()
function place(parent,obj,x,y,z){
  parent.add(obj)
  obj.position.set(x,y,z)
  return obj
}
function mesh(parent,geo,c,x,y,z){
  if(!materials.has(c))materials.set(c,new T.MeshStandardMaterial({color:c,flatShading:true}))
  const m=place(parent,new T.Mesh(geo,materials.get(c)),x,y,z)
  m.castShadow=m.receiveShadow=true
  return m
}
function box(p,c,x,y,z,w,h,d){
  const m=mesh(p,cube,c,x,y,z)
  m.scale.set(w,h,d)
  return m
}
function round(p,c,x,y,z,r,b,h,n=12){
  return mesh(p,new T.CylinderGeometry(r,b,h,n),c,x,y,z)
}
const water=box(scene,0x83bfc6,0,-1.04,0,180,.1,180)
water.castShadow=false
let seed=85
function random(){seed=seed*16807%2147483647;return seed/2147483647}
const waves=[]
for(let i=0;i<220;i++){
  const m=box(scene,0xc5e6df,random()*36-18,-.988,random()*26-13,.13+random()*.52,.01,.045)
  m.castShadow=false
  waves.push(m)
}
function island(x,z,r){
  for(const [y,a,b,h,c] of [[-.98,1.18,1.18,.05,0x99d3cf],[-.9,1.08,1.13,.21,cream],[-.5,.97,1.04,.72,0xb18d68],[-.12,1,.98,.24,grass]]){
    round(scene,c,x,y,z,a*r,b*r,h,16)
  }
}
island(0,0,3.98)
island(-7.8,0,2.88)
island(7.8,0,2.88)
island(4,-5.3,1.4)
function pine(x,z,h){
  box(scene,wood,x,h*.2,z,.13,h*.4,.13)
  round(scene,0x317568,x,h*.52,z,0,.29*h,.74*h,7)
  round(scene,0x479474,x,h*.79,z,0,.24*h,.68*h,7)
}
for(const [x,z,h] of [[-9.7,-.5,2],[-9,-1.35,2.4],[-6.4,-1,1.3],[-9,1.65,.88],[-2.7,-1.1,2.3],[-2,-2,2.9],[2,-2,1.7],[2.8,-1.5,2.3],[2.9,1.7,1.2],[-2.4,2,1.2],[-1.8,2.6,.8],[6.1,-.7,1.7],[9.4,-1,2.5],[9.9,-.1,1.8],[9,1.7,1.1]])pine(x,z,h)
function house(x,z,c,w){
  const p=place(scene,new T.Group(),x,0,z)
  box(p,cream,0,.66,0,w,1.32,1.45)
  for(const s of [-1,1]){
    box(p,c,0,1.64,s*.44,w+.28,.15,1.13).rotation.x=s*.61
    box(p,dark,s*w*.34,.84,.74,.34,.44,.05)
    box(p,wood,s*w*.34,.61,.79,.43,.075,.16)
  }
  box(p,dark,0,.45,.74,.65,.91,.06)
  box(p,c,0,1,.89,.9,.1,.4)
  box(p,wood,w*.28,1.97,-.3,.3,.98,.34)
  box(p,dark,w*.28,2.48,-.3,.38,.12,.42)
  box(p,0xe5cd99,0,.015,1.08,1,.04,.78)
}
house(-7.8,-.77,0x437692,2.1)
house(0,-.55,red,2.8)
house(7.8,-.77,0xd99b37,2.1)
// Beacon on the outer reef
for(let i=0;i<4;i++)round(scene,i%2?red:cream,4,.3+i*.6,-5.3,.64-i*.08,.72-i*.08,.6)
round(scene,dark,4,2.45,-5.3,.64,.64,.14)
round(scene,0xffcf52,4,2.79,-5.3,.36,.36,.55)
round(scene,red,4,3.27,-5.3,0,.63,.54)
const road=x=>.86+.56*Math.cos(x*.84)
for(let j=-100;j<100;j++){
  const x=j*.085,z=road(x), bridge=Math.abs(Math.abs(x)-4.4)<.94
  const angle=Math.atan(.47*Math.sin(x*.84))
  box(scene,bridge?wood:0x627078,x,.035,z,.34,.08,1.21).rotation.y=angle
  if(j%5===0)box(scene,cream,x,.083,z,.22,.02,.045).rotation.y=angle
  if(bridge&&j%6===0)for(const side of [-1,1]){
    box(scene,wood,x,-.32,z+side*.65,.13,1.44,.13)
    box(scene,cream,x,.4,z+side*.65,.15,.1,.15)
  }
}
for(const x of [-8.45,8.45])round(scene,0x627078,x,.035,road(x),.61,.61,.08,20)
function kart(color){
  const p=place(scene,new T.Group(),0,.1,0)
  box(p,dark,0,.21,0,1.32,.17,.73)
  box(p,color,0,.37,0,1.4,.29,.72)
  box(p,cream,.67,.39,0,.09,.12,.54)
  for(const s of [-1,1])for(const t of [-1,1]){
    round(p,0x223140,s*.45,.2,t*.39,.2,.2,.19).rotation.x=Math.PI/2
    round(p,cream,s*.45,.2,t*.39,.09,.09,.21).rotation.x=Math.PI/2
  }
  box(p,color,.14,.65,0,.4,.38,.48)
  mesh(p,new T.SphereGeometry(.32,12,8),color,.14,.99,0)
  box(p,dark,.36,.99,0,.18,.21,.46)
  const cargo=box(p,0xf6b94d,-.43,.77,0,.5,.5,.54)
  box(cargo,cream,0,0,0,.23,1.03,1.03)
  return {p,cargo}
}
const drivers=[kart(0xed572f),kart(0x386ed8)]
const buttons=[...document.querySelectorAll('footer button')]
let follow=-1,angle=.33,tilt=.62,time=4,last=0,zoom=1
const target=new T.Vector3()
function select(i){
  follow=follow===i?-1:i
  buttons.forEach((b,k)=>b.setAttribute('aria-pressed',String(k===follow)))
  document.querySelector('aside').textContent=follow<0?'Drag to orbit · Select a builder to follow':'Select again for overview'
}
buttons.forEach((b,i)=>b.onclick=()=>select(i))
let paused=matchMedia('(prefers-reduced-motion: reduce)').matches
const pause=document.querySelector('#pause')
function label(){pause.textContent=paused?'Play':'Pause'}
label()
pause.onclick=()=>{paused=!paused;label()}
canvas.onpointerdown=e=>canvas.setPointerCapture(e.pointerId)
canvas.onpointermove=e=>{
  if(!canvas.hasPointerCapture(e.pointerId))return
  angle-=e.movementX*.008
  tilt=T.MathUtils.clamp(tilt+e.movementY*.006,.29,1.36)
}
function resize(){renderer.setSize(innerWidth,innerHeight)}
window.onresize=resize
resize()
const origin=new T.Vector3(0,.54,0)
function draw(now){
  const dt=Math.min((now-last)/1000,.05)
  last=now
  if(!paused)time+=dt
  drivers.forEach(({p,cargo},i)=>{
    const phase=(time+12*i)%24, back=phase>=12,u=phase%12
    const f=T.MathUtils.smoothstep(u,1,10)
    const x=7.8*(i-1+(back?1-f:f))
    p.position.set(x,.1,road(x))
    p.rotation.y=Math.atan(.47*Math.sin(x*.84))+Math.PI*(Number(back)+T.MathUtils.smoothstep(u,10,12))
    cargo.visible=!back&&u<10
    const status=u>=10||u<1?(back?'Picking up task':'Unloading') : back?'Returning to base':i?'Delivering to QA':'Delivering to workshop'
    const el=buttons[i].querySelector('span')
    if(el.textContent!==status)el.textContent=status
  })
  waves.forEach((w,i)=>w.scale.x=.33+.25*Math.sin(time*1.4+i))
  const k=1-Math.exp(-dt*5)
  target.lerp(follow<0?origin:drivers[follow].p.position,k)
  zoom+=((follow<0?1:2.3)-zoom)*k
  const aspect=innerWidth/innerHeight,half=Math.max(12,8.4*aspect)/zoom
  Object.assign(camera,{left:-half,right:half,top:half/aspect,bottom:-half/aspect})
  camera.updateProjectionMatrix()
  camera.position.setFromSphericalCoords(40,Math.PI/2-tilt,angle).add(target)
  camera.lookAt(target)
  renderer.render(scene,camera)
}
renderer.setAnimationLoop(draw)
