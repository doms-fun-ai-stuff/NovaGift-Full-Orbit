// Rose Pop. A second flask around the original seven-part NovaGift charm.
// Millimetres from the foot, with a 25 mm bore and a 41 mm straight pull.
import * as T from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import heartUrl from '../art/Heart.glb?url'
import {surface,flare} from './heart.js'
import {oak,optics,ruby} from './optics.js'
import {heelHeight} from './footlight.js'
const tau=Math.PI*2, sat=x=>Math.min(1,Math.max(0,x)), smooth=x=>(x=sat(x),x*x*(3-2*x))
// Recessed punt inside a polished, load-bearing annular foot (mm).
const shell=[[.84,.001],[.62,9.4],[.54,10.2],[.43,10.52],[.27,10.7],[.25,10.87],[.37,11.08],[.51,11.33],
 [.52,12.8],[.46,13.2],[.24,13.55],[.04,14.9],[0,15.45],[.18,16.52],[.54,17.66],
 [1.36,18.79],[2.33,19.41],[3.9,19.89],[5.9,20.06],[25.7,20.06],[28.48,20.01],[29.8,19.87],
 [31.2,19.46],[32.43,18.55],[33.55,17.04],[34.24,15.34],[34.89,14.55],[35.34,14.3],
 [35.95,14.29],[36.37,14.56],[36.78,15.72],[37.35,16.42],[38.24,16.73],[40.62,16.74],
 [41.86,16.58],[42.93,16.06],[43.63,15.34],[43.99,14.52],[44,13.85],[43.81,13.14],[43.48,12.76],[42.88,12.5],
 [35.4,12.5],[34.32,12.62],[33.52,13.45],[32.95,14.48],[32.05,16.08],[30.94,17.05],[29.54,17.58],[27.45,17.85],
 [7.17,17.85],[5.83,17.71],[4.68,17.26],[4.05,16.29],[3.8,14.63],[3.72,13.74],[4.12,.001]]
export async function create({mobile}){
 let seed=2007
 const rand=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296)
 const root=new T.Group();root.name='Rose Pop'
 const glass=new T.Group();glass.name='Rocking flask';root.add(glass)
 const N=mobile?72:112
 function add(parent,geo,mat,name,y=0,order=0){
  const o=new T.Mesh(geo,mat);o.name=name;o.position.y=y;o.renderOrder=order;parent.add(o);return o
 }
 const body=surface(shell,N)
 add(glass,body,optics('inner',true),'Bottle · rear crystal',0,1)
 add(glass,body,optics('outer',true),'Bottle · polished exterior',0,9)
 const base=surface([[1,.01],[1.21,15.3],[1.44,16.72],[1.78,17.62],[2.16,18],[2.42,17.91],[3.1,16.86],[3.57,14.8],[3.76,.01]],N)
 add(glass,base,optics('foot',true),'Rolled foot',0,3)
 const lift=new T.Group();lift.name='Stopper and filament';glass.add(lift)
 const map=oak(rand),endMap=oak(rand,true)
 const cork=new T.MeshStandardMaterial({name:'Honey oak',map,bumpMap:map,bumpScale:.29,roughness:.91,color:0xffebcd,envMapIntensity:.12})
 cork.onBeforeCompile=s=>s.fragmentShader=s.fragmentShader.replace('#include <opaque_fragment>',
  'outgoingLight*=.14+1.7*smoothstep(-.2,.92,normal.x+.46*normal.y);\n#include <opaque_fragment>')
 const trigger=add(lift,surface([[39.7,.001],[39.7,11.41],[39.92,11.81],[40.42,12.08],[41.74,12.17],[43.1,12.25],[44,12.31],[45.28,12.43],[46.62,12.54],[48.02,12.68],[49.74,12.81],[51.4,12.94],[53.5,13.14],[54.19,13.07],[54.56,12.78],[54.7,12.43]],N),cork,'Tap the cork')
 const end=add(trigger,new T.CircleGeometry(12.46,N),new T.MeshStandardMaterial({map:endMap,bumpMap:endMap,bumpScale:.17,roughness:.9,emissiveMap:endMap,emissive:0x988471}),'Top grain',54.697)
 end.rotation.x=-Math.PI/2
 const bottom=add(trigger,new T.CircleGeometry(11.44,N),end.material,'Bottom grain',39.688)
 bottom.rotation.x=Math.PI/2
 const wire=new T.Group();lift.add(wire);wire.position.y=39.71;wire.name='Fine suspension'
 const g=new T.MeshStandardMaterial({color:0xffcb82,metalness:.94,roughness:.18})
 add(wire,new T.CylinderGeometry(.091,.091,11.96,12),g,'Thread',-5.95)
 add(wire,new T.CylinderGeometry(.28,.21,1.25,16),g,'Ferrule',-11.33)
 const loop=add(wire,new T.TorusGeometry(.92,.17,10,36),g,'Wire eye',-12.5);loop.rotation.y=Math.PI/2
 const {scene}=await new GLTFLoader().loadAsync(heartUrl)
 const charm=scene.getObjectByName('CharmMount')
 charm.scale.setScalar(1000);charm.position.y=-13.21;wire.add(charm);ruby(charm,true)
 const waterRows=[[4.21,.002],[3.97,13.22],[4.29,15.94],[4.88,16.86],[6.04,17.44],[8,17.62],[14,17.62],[18,17.62]]
 for(let i=0;i<=30;i++){
  const k=i/30
  waterRows.push([26.2+.59*Math.exp(-k*38),Math.max(.001,17.62*(1-k))])
 }
 const water=surface(waterRows,N),pos=water.attributes.position,rest=pos.array.slice()
 add(glass,water,optics('liquid-back',true),'Rose · rear lens',0,2)
 add(glass,water,optics('liquid',true),'Rose · wave',0,6)
 const bead=optics('bead',true),sphere=new T.SphereGeometry(1,18,12),bubbles=[],pearls=[]
 function bubble(name,r,x,z){
  const o=add(glass,sphere,bead,name,0,7);o.position.set(x,0,z);o.scale.setScalar(r);return o
 }
 for(let i=0;i<(mobile?42:64);i++){
  const theta=rand()*tau,rad=13.4+rand()*2.44,r=.112+rand()**3*.66
  const x=Math.sin(theta)*rad,z=Math.cos(theta)*rad
  if(Math.abs(x)<9.7&&z>0)continue
  bubbles.push({o:bubble('Effervescence',r,x,z),phase:rand()*tau,f:rand(),x,z,r})
 }
 for(let j=0;j<23;j++){
  const a=rand()*tau,r=13.8+2.8*rand()
  pearls.push({o:bubble('Pearl at surface',.12+rand()**3*.33,r*Math.sin(a),r*Math.cos(a)),phase:a})
 }
 for(const [x,z,f,r] of [[-12,5,.37,1.05],[-11.8,8,.87,.54],[-9.3,9,.14,.59],[12.7,6,.48,1.04],[11,8,.06,.73],[12.3,6,.94,.44],[11.8,7,.72,.32],[-13,7,.61,.4],[-11,9,.74,.37],[-12.4,7,.07,.22]]){
  bubbles.push({o:bubble('Rising bubble',r,x,z),phase:rand()*tau,f,x,z,r})
 }
 const high=[[-10.8,4,2.26],[2.6,10,1.45],[10.6,3,2.14]].map(([x,z,r],i)=>({x,z,r,o:bubble('Leaping bead '+(i+1),r,x,z),i}))
 const lip=flare(0xffecc9),flash=flare(0xfff9ed);glass.add(lip);wire.add(flash)
 lip.position.set(13.8,42,8.35);flash.position.set(-6,-19,2)
 let tilt=0,velocity=0,waveX=0,waveZ=0,speedX=0,speedZ=0,energy=0
 function update(p,t,dt,{vx=0,vy=0,yaw=0,reduced=false,rock=0}={}){
  const h=Math.min(dt||0,1/30),pull=41*smooth((p-.14)/.60),upright=smooth(p/.30)
  if(reduced){energy=velocity=tilt=waveX=waveZ=speedX=speedZ=0}
  else{
   const u=Math.tanh(vx*.3-1.25*rock),v=Math.tanh(vy*.28+rock*.74)
   velocity+=(u*8-tilt*55-6.7*velocity)*h
   tilt+=velocity*h
   speedX+=(u*11-100*waveX-5.6*speedX)*h;waveX+=speedX*h
   speedZ+=(v*12-102*waveZ-6*speedZ)*h;waveZ+=speedZ*h
   energy=Math.min(1,energy*Math.exp(-2.6*h)+(Math.abs(u)+Math.abs(v))*h*3.8)
  }
  const angle=(.247+.026*Math.tanh(tilt*6))*(1-upright)
  glass.rotation.z=angle;glass.position.set(25*Math.sin(angle),heelHeight(shell,angle),0)
  lift.position.y=pull
  const clear=smooth((pull-37.8)/3.2)
  wire.rotation.z=reduced?0:clear*(.15*Math.tanh(waveX*5)+.086*Math.sin((p-.74)*18)*(1-smooth((p-.74)/.26)))
  const side=(waveX*Math.cos(yaw)+waveZ*Math.sin(yaw)),front=(waveZ*Math.cos(yaw)-waveX*Math.sin(yaw))
  const dx=-Math.tan(angle)*.43+.073*Math.tanh(side*7),dz=.086*Math.tanh(front*6)
  const swell=reduced?0:.45+.57*energy
  function level(x,z,r){
   const d=(pull-19.9)/20-r/30
   const ripple=d>0&&d<.51?Math.sin(12.32*d)*Math.sin(6.16*d)*.61:0
   return dx*x+dz*z+Math.sin(.31*x+t*1.85)*Math.cos(.21*z+.9*t)*swell+ripple+.49*rock*Math.sin(z*.16-t*2)
  }
  for(let k=8*(N+1);k<pos.count;k++){
   const x=rest[k*3],z=rest[k*3+2],r=Math.hypot(x,z)
   const y=Math.min(29.42,rest[k*3+1]+level(x,z,r)),q=1-.014*Math.max(y-27.55,0)
   pos.setXYZ(k,x*q,y,z*q)
  }
  water.computeVertexNormals();pos.needsUpdate=true
  for(const b of bubbles){
   const j=reduced?0:Math.sin(b.phase+1.1*t)
   b.o.position.set(b.x+waveX*1.65,7.7+13*b.f+j*.45+1.2*energy,b.z+waveZ*1.7)
  }
  for(const {o,phase} of pearls){
   const {x,z}=o.position
   o.position.y=Math.min(29.1,26.24+level(x,z,15)+.065*Math.sin(phase))
  }
  for(const {o,x,z,r,i} of high){
   const a=reduced?0:Math.sin(t*1.9+2.3*i),pop=1-smooth((p-.06)/.22)
   o.position.set(x+.3*a,Math.min(31.22,27.18+level(x,z,12)+(1.94+.84*a+energy)*pop+r*.54),z)
   o.scale.setScalar(Math.max(.01,r*pop));o.visible=pop>.02
  }
  const sparkle=(o,q)=>{o.material.opacity=q;o.visible=q>.001&&!reduced;o.scale.setScalar(7.3*(.55+.45*q))}
  sparkle(lip,Math.sin(Math.PI*sat(p/.14))**4);sparkle(flash,Math.sin(Math.PI*sat((p-.74)/.256))**4)
 }
 function framing(p){
  const k=smooth((p-.075)/.64)
  return {y:29.8+17.1*k,span:76+43*k,width:59+4*k}
 }
 return {root,flask:glass,trigger,update,framing}
}
