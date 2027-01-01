// Green Blend · hand-profiled hollow flask. All lengths here are millimetres.
import * as T from 'three'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'
import {surface,flare} from './heart.js'
import {oak} from './optics.js'
import {heelHeight} from './footlight.js'
import {finish,stopper} from './green-light.js'
const tau=Math.PI*2,sat=t=>Math.min(1,Math.max(0,t))
const ease=t=>(t=sat(t),t*t*(3-2*t))
const profile=[[1,.001],[.81,9.7],[.75,10.6],[.62,10.95],[.38,11.12],[.32,11.34],[.39,11.55],[.6,11.81],
 [.69,12.2],[.6,14],[.42,14.65],[.10,15.7],[0,16.9],[.14,18.26],[.43,19.25],[.95,19.78],[1.65,20],[3.7,20],[5.8,19.95],
 [28.1,19.95],[29.4,19.85],[30.58,19.61],[31.53,19.22],[32.62,18.46],[33.45,17.44],[34.1,16.2],[34.57,14.6],[34.87,13.85],[35.16,13.52],
 [35.48,13.39],[35.77,13.3],[36.24,13.36],[36.52,13.6],[36.72,13.67],[36.98,13.5],[37.35,13.52],[37.6,13.71],[37.8,14.45],[38.05,15.21],[38.48,15.62],[39.07,15.82],[40.37,15.88],[42.03,15.79],[42.86,15.55],[43.5,14.99],[43.91,14.2],[44,13.1],[44,10.12],[43.96,9.7],[43.62,9.2],[43.08,9.02],[42.41,8.98],[35.43,8.98],[34.47,9.38],[33.73,10.3],[33.19,11.8],[32.84,13.88],[32.25,15.73],[31.48,16.76],[30.54,17.34],[29.32,17.71],[28.29,17.86],[7.11,17.86],[6.24,17.71],[5.65,17.43],[5.2,16.99],[4.86,16.25],[4.7,15.2],[4.86,.001]]
export async function create({mobile}){
 let seed=116
 const rand=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296)
 const root=new T.Group(),flask=new T.Group(),N=mobile?80:120
 root.name='Green Blend';root.add(flask);flask.name='Round green flask'
 function make(parent,name,g,m,order=0){
  const o=new T.Mesh(g,m);o.name=name;o.renderOrder=order;parent.add(o);return o
 }
 const shell=surface(profile,N)
 make(flask,'Crystal wall',shell,finish('glass'),9)
 make(flask,'Inner crystal',shell,finish('glass-back'),1)
 const cap=new T.Group();cap.name='Stopper';flask.add(cap)
 const cork=surface([[0,.001],[0,8],[.18,8.43],[.50,8.61],[1,8.67],[1.6,8.68],[2.9,8.7],[4,8.77],[6,8.81],[7.34,8.85],[8.2,8.96],[10.5,9.09],[12.4,9.24],[14.8,9.36],[15.13,9.26],[15.27,9.08]],N)
 const trigger=make(cap,'Natural cork',cork,stopper(oak(rand)))
 const endGrain=stopper(oak(rand,true),true)
 const lid=make(cap,'Cork end',new T.CircleGeometry(9.09,N),endGrain)
 lid.rotation.x=-Math.PI/2;lid.position.y=15.26
 const underside=make(cap,'Cork underside',new T.CircleGeometry(8.03,N),endGrain)
 underside.rotation.x=Math.PI/2;underside.position.y=-.012
 const rows=[[5.02,.001],[4.9,14.95],[5.12,16],[5.5,16.78],[6.02,17.3],[6.62,17.54],[7.6,17.65],[15,17.65]]
 const layers=mobile?22:34
 for(let j=0;j<=layers;j++)rows.push([25,Math.max(.001,17.65*(1-j/layers))])
 const fluid=surface(rows,N),pos=fluid.attributes.position,ref=pos.array.slice()
 make(flask,'Lime infusion',fluid,finish('juice-back'),2)
 make(flask,'Meniscus',fluid,finish('juice'),6)
 const white=new T.MeshStandardMaterial({color:0xfff9ed,metalness:.013,roughness:.45,envMapIntensity:.45})
 white.onBeforeCompile=s=>s.fragmentShader=s.fragmentShader.replace('#include <opaque_fragment>',`
  float shade=smoothstep(-.95,.74,normal.x+.77*normal.y);
  outgoingLight*=.075+shade*1.44;
  outgoingLight+=vec3(.13,.39,.002)*pow(max(0.,-normal.y-.18*normal.x),2.);
  #include <opaque_fragment>`)
 const face=new T.Group();face.name='Face';face.rotation.y=.19;flask.add(face)
 const eyes=[-1,1].map(side=>{
  const eye=make(face,side<0?'Left eye':'Right eye',new T.SphereGeometry(1,36,24),white)
  eye.position.set(5.63*side,15.38,14.15);eye.rotation.y=side*.335;return eye
 })
 const pearls=[],rising=[],bead=finish('pearl'),small=new T.SphereGeometry(1,10,7),large=new T.SphereGeometry(1,24,16)
 function bubble(parent,name,r){
  const o=make(parent,name,r>.64?large:small,bead,7);o.scale.setScalar(r);return o
 }
 // Scatter the foam irregularly along the moving contact line.
 for(let i=0;i<(mobile?69:110);i++){
  const a=(i+rand()*.8)*tau/(mobile?69:110),r=.12+.9*rand()**2,d=16.97-r-.84*rand()
  pearls.push({o:bubble(flask,'Foam',r),x:Math.sin(a)*d,z:Math.cos(a)*d,r})
 }
 for(let i=0;i<(mobile?39:68);i++){
  const a=tau*rand(),d=Math.sqrt(rand())*16.3,r=.09+.47*rand()**3
  rising.push({o:bubble(flask,'Pearl',r),x:Math.sin(a)*d,z:Math.cos(a)*d,r,phase:rand(),speed:.07+.10*rand()})
 }
 // Fine suspended gas in one draw. It moves slowly behind the larger spheres.
 const motes=[]
 for(let i=0;i<(mobile?460:1080);i++){
  const a=tau*rand(),r=16.92*Math.sqrt(rand()),s=.024+rand()**3*.097
  motes.push(new T.OctahedronGeometry(s).translate(Math.sin(a)*r,7+rand()*13,Math.cos(a)*r))
 }
 const powder=make(flask,'Microbubbles',mergeGeometries(motes),new T.MeshBasicMaterial({color:0xc5ff64,transparent:true,opacity:.69,depthWrite:false}),5)
 for(const g of motes)g.dispose()
 const drops=[[-10.5,6.3,2.35],[1.3,9.2,1.47],[9.1,7.9,2.45]].map(([x,z,r],i)=>({x,z,r,i,o:bubble(flask,'Surface bead',r)}))
 const burst=Array.from({length:11},(_,i)=>({i,o:bubble(flask,'Released bead',i===0?2.75:.25+rand()*1.07),a:rand()*tau,r:rand()*4.2}))
 const wink=flare(0xeaffbb);flask.add(wink)
 let sx=0,sz=0,dx=0,dz=0,activity=0
 function update(p,t,dt,{vx=0,vy=0,yaw=.215,reduced=false,rock=0,rockProgress=0}={}){
  const h=Math.min(dt,1/30),cycle=tau*rockProgress,turn=.5-.5*Math.cos(cycle)
  const u=Math.tanh(vx*.36+rock),v=Math.tanh(vy*.29)
  if(reduced)sx=sz=dx=dz=activity=0
  else{
   dx+=(u*9-79*sx-5*dx)*h;sx+=h*dx
   dz+=(v*9-81*sz-5*dz)*h;sz+=h*dz
   activity=Math.min(1,activity*Math.exp(-2.8*h)+h*3.5*(Math.abs(u)+Math.abs(v)))
  }
  // Bank in the bottle's frame. Turning the camera must reveal its other
  // side, without revolving the lean, eyes or liquid level with the viewer.
  const straight=ease(p/.26),bank=(.317-.502*turn)*(1-straight)
  flask.rotation.z=bank
  const tilt=27.98*Math.sin(bank),drop=ease((p-.40)/.38)
  flask.position.set(tilt-10*drop,heelHeight(profile,bank),0)
  // Pull along the bore first, then place the stopper next to the bottle.
  const lift=ease((p-.15)/.22),out=ease((p-.345)/.255),fall=ease((p-.56)/.30)
  const bounce=Math.sin(Math.PI*sat((p-.86)/.1))*.88
  const arc=37.25+13.25*lift+2.26*Math.sin(Math.PI*out)
  cap.position.set(32.8*out,arc*(1-fall)+bounce,4.4*out)
  cap.rotation.set(.09*Math.sin(Math.PI*out),.73*out,-.32*Math.sin(Math.PI*out))
  const eyeBlink=reduced?0:Math.max(Math.exp(-Math.pow((p-.34)*32,2)),Math.exp(-Math.pow((t%6.8-5.9)*19,2)))
  for(const eye of eyes)eye.scale.set(2.43,3.93*(1-.87*eyeBlink),1.56)
  const cu=Math.cos(yaw),su=Math.sin(yaw)
  const waveX=-Math.sin(bank)*.62+.053*Math.tanh(6*(sx*cu+sz*su))
  const waveZ=.06*Math.tanh(7*(sz*cu-sx*su))
  const drift=.88*Math.sin(cycle)+.12*activity
  const froth=Math.sin(sat((p-.23)/.7)*Math.PI)**2
  const level=(x,z)=>{
   const wave=Math.sin(.27*x+.084*z+t*1.75)*(.64+.5*activity)+.65*drift*Math.sin(t*3.1-z*.15)
   const splash=1.04*froth*Math.cos(.38*Math.hypot(x,z)-p*22)
   return Math.min(28.8,24.75+x*waveX+z*waveZ+wave+splash+.41*Math.exp(-Math.abs(17.65-Math.hypot(x,z))*3))
  }
  for(let j=8*(N+1);j<pos.count;j++)pos.setY(j,level(ref[j*3],ref[j*3+2]))
  pos.needsUpdate=true;fluid.computeVertexNormals()
  for(const {o,x,z,r} of pearls)o.position.set(x,level(x,z)+.32*r,z)
  for(const {o,x,z,r,speed,phase} of rising){
   const q=(phase+t*speed+p*.8)%1
   o.position.set(x+.72*sx,7.4+q*(level(x,z)-8.1),z+.72*sz)
   o.scale.setScalar(r*(.09+.91*Math.sin(q*Math.PI)**.42))
  }
  powder.rotation.y=t*.058;powder.position.y=.28*Math.sin(t*1.5)
  for(const {o,x,z,r,i} of drops){
   const a=level(x,z)+r*(.72+.51*Math.sin(t*1.62+2.11*i)+.35*activity)+.4
   o.position.set(x+.41*drift,Math.min(29.86,a),z)
  }
  for(const {i,o,a,r} of burst){
   const q=sat((p-.34-.009*i)/.5)
   o.visible=q>0&&q<1
   if(!o.visible)continue
   const radial=r+Math.max(q-.66,0)*16
   o.position.set(radial*Math.sin(a),24+36*(1-(1-q)**1.75)-i*.83*q,radial*Math.cos(a))
   o.scale.setScalar((i===0?2.75:.31+.07*i)*Math.sin(Math.PI*q)**.39)
  }
  wink.position.copy(burst[0].o.position);wink.scale.setScalar(11)
  wink.material.opacity=Math.sin(Math.PI*sat((p-.698)/.19))**4
  wink.visible=!reduced&&wink.material.opacity>.001
 }
 function framing(p,{pitch}){
  const settle=ease((p-.43)/.54)
  // At steep angles the loose cork swings above or below the bottle in
  // screen space. Leave space for both throughout the orbit.
  const clearance=18*ease(Math.abs(pitch)/.87)
  return {y:31.9-9*settle,span:79+8*Math.sin(Math.PI*p)**2+(clearance-12)*settle,width:65+19*ease((p-.26)/.41)}
 }
 function inspection(area,point){
  if(area===0){cap.localToWorld(point.set(0,8,0));return 34}
  if(area===1){face.localToWorld(point.set(0,15,13.7));return 28}
  flask.localToWorld(point.set(0,area===2?25:7,0));return area===2?43:48
 }
 return {root,flask,trigger,framing,update,inspection}
}
