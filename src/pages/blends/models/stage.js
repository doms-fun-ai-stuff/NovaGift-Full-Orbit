import * as T from 'three'
import {footlight} from './footlight.js'

// Studio card layout derived from the Ivory and Emerald material studies.
// HDR window panes and flags give metal and glass distinct reflection lines.
export function studio(scene,renderer,gift,model){
 renderer.toneMapping=T.ACESFilmicToneMapping;renderer.toneMappingExposure=1
 const green=gift==='green'
 const rig=new T.Scene(),items=[]
 const panel=(x,y,z,w,h,power,tint)=>{
  const m=new T.Mesh(new T.PlaneGeometry(w,h),new T.MeshBasicMaterial({color:new T.Color(tint).multiplyScalar(power),side:T.DoubleSide}))
  m.position.set(x,y,z);m.lookAt(0,0,0);rig.add(m);items.push(m)
 }
 rig.background=new T.Color(0x27232a)
 panel(0,8,0,18,18,1.8,0xfff7f0)
 panel(0,-6,0,14,14,.5,green?0x476554:0x875262)
 for(const y of [-1.2,1.3,3.8])for(const x of [-.95,.95])panel(-4.6,y,1.7+x,1.69,2.31,6.5,0xfff4e4)
 panel(4,1,1.5,.42,5.8,9.5,0xfffbf8);panel(4,0,2.45,.24,6,3,0xffdaa6)
 panel(2.8,1,-4,2,5,3.8,green?0xd9efe7:0xffdad7);panel(-.1,.2,5,4,4,.45,0xffffff)
 panel(1.1,3.2,4,2.75,.35,4.5,0xffecdd)
 const gen=new T.PMREMGenerator(renderer),env=gen.fromScene(rig,.012,.05,30)
 scene.environment=env.texture;scene.environmentIntensity=.68
 gen.dispose();for(const m of items){m.geometry.dispose();m.material.dispose()}
 const key=new T.DirectionalLight(0xffe4c9,green?2.92:2.9)
 key.target.position.set(0,38,0)
 const edge=new T.DirectionalLight(0xffe6d4,green?1.65:1.3)
 edge.position.set(88,90,-100)
 scene.add(key,key.target,edge,new T.HemisphereLight(0xfff5ee,green?0x6c8076:0x905663,.58))
 key.position.set(green?100:103,green?152:118,green?63:26)
 const light=footlight(scene,model,green)
 return {
  update:light.update,
  dispose(){scene.environment=null;env.dispose();light.dispose()}
 }
}
