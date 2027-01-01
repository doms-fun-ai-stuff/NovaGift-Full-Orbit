// Lava Pop uses the Blend studio's hollow crystal, cork and fluid solver.
// All lengths in millimetres. Each moving part is a separate 3D object.
const tau=2*Math.PI,unit=x=>Math.min(1,Math.max(0,x))
const ease=x=>(x=unit(x),x*x*(3-2*x))
const ramp=(a,b,p)=>ease((p-a)/(b-a))

import * as T from 'three'
import * as flasks from './green.js'
import * as lighting from './stage.js'
import {flare} from './heart.js'

export async function create({mobile,renderer}){
 const model=await flasks.create({mobile})
 const {flask,root}=model
 root.name='Lava Pop'
 flask.name='Kiln glass'
 const scene=new T.Scene(),camera=new T.PerspectiveCamera(27,1,1,650)
 scene.add(root)
 const studio=lighting.studio(scene,renderer,'green',model)
 scene.getObjectByName('Glass foot and stopper contact').material.uniforms.tint.value.set(0xff5621)
 const find=name=>flask.getObjectByName(name)
 const cap=find('Stopper')
 const seconds={value:0},pressure={value:0}
 let seed=170
 function random(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296}
 // Keep the shared window highlights and heel refractions. Shade the brew
 // in flask coordinates so the plumes move with the liquid as it sloshes.
 for(const name of ['Crystal wall','Inner crystal','Lime infusion','Meniscus','Foam']){
   const m=find(name).material,compose=m.onBeforeCompile
   const glass=name==='Inner crystal'||name==='Crystal wall',bead=name==='Foam'
   m.customProgramCacheKey=()=>'lava-'+name
   m.color.set(glass?0xfff7ee:bead?0xff8a20:0xe92107)
   m.onBeforeCompile=(s,r)=>{
     compose(s,r)
     s.uniforms.secs=seconds;s.uniforms.hot=pressure
     const pigment=glass?
       'outgoingLight=vec3(outgoingLight.r,min(outgoingLight.g,outgoingLight.r*1.04),outgoingLight.b)+vec3(.97,.065,.002)*max(0.,outgoingLight.g-outgoingLight.r);':
       bead?
       'outgoingLight=vec3(outgoingLight.g*1.6+outgoingLight.r,.004+.073*outgoingLight.g+outgoingLight.r*.66,.002+outgoingLight.b*.95);':
       `vec3 p=posMM;
        float h=clamp((p.y-5.)/20.,0.,1.);
        float cell=sin(.49*p.x+.43*p.z+2.2*cos(h*6.-secs*.94)+.4*secs);
        float ember=sin(.73*p.z-.16*p.x-h*4.7+secs*.78);
        float band=.5+.5*sin(8.*h+.98*cell+.5*ember-secs);
        float plume=smoothstep(.4,1.,.55+.29*cell+.21*ember);
        float heat=pow(1.-h,2.)+.18*plume+.32*hot+.08*band;
        vec3 molten=mix(vec3(.19,.00025,.006),vec3(.93,.002,.003),.23+.7*band);
        molten+=vec3(.35,.008,.002)*heat+vec3(.34,.013,.001)*top+vec3(.52,.034,.003)*spill;
        molten+=vec3(.68,.102,.002)*pow(1.-h,11.)+vec3(.48,.016,.002)*f;
        float fissure=abs(cell+.63*ember-.46*h);
        float seam=1.-smoothstep(.018,.09,fissure);
        molten+=vec3(1.,.095,.002)*(seam*.65+.24/(.15+fissure))*(.22+.8*hot)*(.23+.7*plume);
        molten*=vec3(1.,.12,.32)+vec3(0.,.46,.0)*smoothstep(.68,1.,heat);
        molten+=vec3(.62,.16,.005)*pow(1.-h,18.)*smoothstep(.83,.99,wall);
        molten=mix(molten,vec3(.27,.001,.006),.63*base*top);
        outgoingLight=molten+lights*.042;
        diffuseColor.a=${name==='Meniscus'?'clamp(.105+.74*top+.54*spill+.7*f+.09*plume+.64*(1.-transmission),.09,1.)':'1.'};`
     s.fragmentShader='uniform float secs;uniform float hot;\n'+s.fragmentShader.replace('#include <opaque_fragment>',pigment+'\n#include <opaque_fragment>')
   }
 }
 find('Lime infusion').name='Molten cherry'
 find('Microbubbles').material.color.set(0xffb54d)
 // Curved asymmetric enamel teardrops. The eyelids compress before the pop.
 const eyes=[find('Left eye'),find('Right eye')]
 const eyeMaterial=new T.MeshStandardMaterial({color:0xfff9ee,emissive:0xfff8eb,emissiveIntensity:.38,roughness:.24})
 eyeMaterial.onBeforeCompile=s=>{
   s.fragmentShader=s.fragmentShader.replace('#include <opaque_fragment>',`
    float enamel=smoothstep(-.7,.6,normal.x*.52+normal.y+.16*normal.z);
    outgoingLight*=.28+1.74*enamel;
    outgoingLight+=vec3(.29,.017,.001)*pow(max(0.,-normal.y),2.);
    #include <opaque_fragment>`)
 }
 const retired=new Set()
 for(const [i,eye] of eyes.entries()){
   retired.add(eye.geometry);retired.add(eye.material)
   const side=i===0?-1:1,s=new T.Shape()
   s.moveTo(-2.77*side,1.13)
   s.lineTo(2.42*side,4.04)
   s.quadraticCurveTo(3.53*side,1.69,2.72*side,-1.2)
   s.bezierCurveTo(1.38*side,-5.96,-2.34*side,-4.31,-2.77*side,.45)
   s.closePath()
   eye.geometry=new T.ExtrudeGeometry(s,{depth:.95,steps:1,curveSegments:24,bevelEnabled:true,bevelSegments:6,bevelSize:.43,bevelThickness:.57})
   eye.geometry.translate(0,0,-.5)
   const v=eye.geometry.attributes.position
   for(let j=0;j<v.count;j++)v.setZ(j,v.getZ(j)-.052*v.getX(j)**2-.024*v.getY(j)**2)
   eye.geometry.computeVertexNormals()
   eye.material=eyeMaterial
   eye.position.set(side*5.78,16.55,14.82)
   eye.rotation.y=side*.365
 }
 for(const v of retired)v.dispose()
 // Reuse the natural cork with a light red wash on the side grain only.
 // The end grain, bevels and dimensions are the original Blend stopper.
 find('Natural cork').material.color.set(0xffafa4)
 // A single instanced draw for the entire thin-film spray.
 const foamMaterial=new T.ShaderMaterial({
  transparent:true,depthWrite:false,toneMapped:false,
  vertexShader:`varying vec3 N;varying float heat;
    void main(){N=normalize(normalMatrix*mat3(instanceMatrix)*normal);heat=instanceColor.r;
    gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.);}`,
  fragmentShader:`varying vec3 N;varying float heat;
    float gloss(vec3 n,vec3 v,float e){return pow(max(0.,dot(n,normalize(v))),e);}
    void main(){
      vec3 n=normalize(N);
      float rim=pow(1.-clamp(n.z,0.,1.),1.5);
      float glint=gloss(n,vec3(-.45,.63,.67),40.)+gloss(n,vec3(.68,.36,.6),100.);
      float bounce=gloss(n,vec3(.1,-.78,.56),5.);
      vec3 body=mix(vec3(.64,.008,.003),vec3(1.,.12,.003),heat);
      vec3 c=body*(.53+.53*n.z)+vec3(1.,.54,.053)*bounce+vec3(1.,.36,.032)*rim;
      c+=vec3(1.,.95,.89)*(glint*3.+gloss(n,vec3(-.71,-.41,.53),92.));
      gl_FragColor=vec4(c,clamp(.44+.34*heat+.69*rim+glint,.45,.98));
      #include <colorspace_fragment>
    }`
 })
 const froth=new T.InstancedMesh(new T.SphereGeometry(1,mobile?13:20,mobile?10:14),foamMaterial,216)
 froth.name='Amber effervescence';froth.frustumCulled=false;froth.renderOrder=10
 flask.add(froth)
 const transform=new T.Object3D(),tint=new T.Color()
 const fizz=Array.from({length:216},(_,i)=>{
   froth.setColorAt(i,tint.setRGB(random(),0,0))
   return {a:random()*tau,s:random(),u:random(),v:random(),offset:random()}
 })
 const glow=flare(0xffb44c);flask.add(glow)
 const focus=new T.Vector3()
 let w=0,h=0
 function draw({p=0,t=0,dt=.016,yaw=.19,pitch=.158,zoom=0,vx=0,vy=0,reduced=false,width,height,ratio=1}){
   if(width!==w||height!==h){
     w=width;h=height;camera.aspect=w/h
     renderer.setPixelRatio(ratio);renderer.setSize(w,h,false)
   }
   const build=ramp(0,.24,p)
   const push=ramp(.27,.48,p),decay=ramp(.5,.93,p)
   const pulse=build*(1-ramp(.235,.33,p)),swell=push*(1-decay)
   pressure.value=pulse+.58*swell;seconds.value=t
   const shake=Math.sin(p*94+p*p*183)*pulse
   const q=.26*build+.74*ramp(.25,.92,p)
   model.update(q,t,dt,{vx:vx+shake*4,vy,yaw,reduced})
   const roll=.059*shake
   flask.rotation.z+=roll
   flask.position.x+=1.46*shake
   flask.position.y+=Math.abs(roll)*16
   const lift=ramp(.22,.312,p)
   const flight=unit((p-.293)/.396)
   const fall=unit((p-.689)/.162)
   const rebound=3.6*Math.sin(fall*2*Math.PI)**2*(1-fall)
   const spin=-tau*flight-.15*Math.sin(fall*2*Math.PI)*(1-fall)
   cap.position.set(33*ramp(.274,.513,p)+7.7*Math.sin(spin),37.25+1.28*pulse+15*lift+38*flight-90.25*flight*flight+rebound+7.7*(1-Math.cos(spin)),.82*shake+3.4*flight)
   cap.rotation.set(.13*Math.sin(flight*Math.PI),1.7*flight,spin)
   const blink=reduced?0:Math.max(Math.exp(-(((p-.247)*36)**2)),Math.exp(-(((t%6.4-5.85)*21)**2)))
   for(const eye of eyes)eye.scale.set(1,(1-.3*pulse)*(1-.89*blink),1)
   eyeMaterial.emissiveIntensity=.91+1.32*pulse
   glow.visible=!reduced&&p>.227&&p<.39
   glow.material.opacity=Math.sin(Math.PI*ramp(.23,.39,p))*.56
   glow.scale.setScalar(15);glow.position.set(-4,44.1,8.5)
   let count=0
   function bubble(x,y,z,r,stretch=1){
     if(r<.036)return
     transform.position.set(x,y,z);transform.scale.set(r,stretch*r,r);transform.updateMatrix()
     froth.setMatrixAt(count++,transform.matrix)
   }
   // Foam climbs through the open bore, then wells over the rim.
   const rise=ramp(.236,.4,p),head=23+rise*(22.6+3.8*swell)
   if(rise>0)for(let i=0;i<93;i++){
     const {a,s,u,v,offset}=fizz[i],r=.45+1.95*u*u
     const y=24+v*(head-24)+.54*Math.sin(t*3+offset*6)
     const d=Math.sqrt(s)*(7.6-r*.32+ramp(41,46,y)*(3.3+4*swell))
     bubble(Math.sin(a)*d,y,Math.cos(a)*d,r*rise)
   }
   // Spill follows the glass shoulder on three sides, clearing the eyes.
   for(let i=93;i<162;i++){
     const {s,u,v,offset}=fizz[i],k=i%3
     const life=unit((p-.346-offset*.235)/.377)
     const angle=[-.85,1.39,3.12][k]+(s-.5)*.59
     const y=46.7-32*life*life+v*1.35
     const d=8.1+8.4*ramp(0,.27,life)+4.6*ramp(0,.42,life-.13)+.9*Math.sin(life*Math.PI)
     bubble(Math.sin(angle)*d,y,Math.cos(angle)*d,(.36+u*1.79)*Math.sin(life*Math.PI)**.51,1+life*.29)
   }
   for(let i=162;i<fizz.length;i++){
     const {a,s,u,v,offset}=fizz[i],life=unit((p-.304-offset*.135)/(.35+u*.14))
     const d=3+life*(17+10*v),y=43+(66+42*u)*life-(104+42*u)*life*life
     bubble(Math.sin(a)*d,y,Math.cos(a)*d,(.3+1.17*s*s)*Math.sin(life*Math.PI)**.35)
   }
   froth.count=count;froth.instanceMatrix.needsUpdate=true
   studio.update()
   const wide=ramp(.145,.30,p)*(1-ramp(.57,.90,p))
   const clearance=ramp(.2,.66,p)
   const span=Math.max(77+16*wide-8*decay,(64+25*clearance+12*wide)/camera.aspect)
   const view=span*(1-.312*zoom*(1-wide))
   focus.set(0,30.5+4.25*wide-4.6*decay-5*zoom,0)
   camera.position.set(Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch),Math.cos(yaw)*Math.cos(pitch)).multiplyScalar(view/(2*Math.tan(Math.PI*camera.fov/360))).add(focus)
   camera.lookAt(focus);camera.updateProjectionMatrix()
   renderer.render(scene,camera)
 }
 return {draw,dispose:studio.dispose,root}
}
