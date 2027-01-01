import * as T from 'three'
import {heelOptics} from './footlight.js'
// CPU-generated granular cork, seeded once. Cell borders are recessed in the bump map.
export function oak(rand,face=false){
 const w=face?640:1280,h=face?640:400,n=face?32:80,m=face?32:21
 const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h
 const c=canvas.getContext('2d'),img=c.createImageData(w,h)
 const sites=Array.from({length:n*m},()=>[.08+.84*rand(),.08+.84*rand(),rand()])
 for(let j=0;j<h;j++)for(let i=0;i<w;i++){
  const x=i*n/w+.1*Math.sin(j*.42+i*.25)+.06*rand(),y=j*m/h+.077*Math.sin(i*.56+j*.22)+.04*rand()
  let d=5,e=5,p=0
  for(let v=Math.floor(y)-1;v<=Math.floor(y)+1;v++)for(let u=Math.floor(x)-1;u<=Math.floor(x)+1;u++){
    const s=sites[((v+m)%m)*n+(u+n)%n],a=(u+s[0]-x)**2+(v+s[1]-y)**2
    if(a<d){e=d;d=a;p=s[2]}else if(a<e)e=a
  }
  const k=4*(j*w+i),light=1-.45*(1-p)**2-.56*Math.exp(-21*(e-d))-.085*d+(rand()-.5)*.18
  img.data[k]=224*light;img.data[k+1]=154*light;img.data[k+2]=83*light;img.data[k+3]=255
 }
 c.putImageData(img,0,0)
 for(let i=0;i<1620;i++){
  const x=rand()*w,y=rand()*h,a=.66+rand()**4*6.4,b=.3+rand()*.96,angle=face?rand()*Math.PI:rand()*.28-.14
  c.beginPath();c.ellipse(x,y+b*.67,a,b,angle,0,Math.PI*2);c.fillStyle='#ffe0a345';c.fill()
  c.beginPath();c.ellipse(x,y,a,b,angle,0,Math.PI*2);c.fillStyle='#32170693';c.fill()
 }
 const map=new T.CanvasTexture(canvas);map.anisotropy=4;map.colorSpace=T.SRGBColorSpace;return map
}
// Analytic strip lights. Real front and rear surfaces, without stacking
// multiple screen-space transmission passes at the mobile neck and base.
const light=`
 vec3 V=normalize(vViewPosition), N=normal;
 float f=pow(max(0.,1.-abs(dot(N,V))),2.65);
 vec3 R=reflect(-V,N);
 float u=atan(R.x,R.z), v=R.y;
 float pane=(1.-smoothstep(.085,.125,abs(u+1.06+v*.08)))*smoothstep(-.63,.03,v)*(1.-smoothstep(.74,.92,v));
 float cool=exp(-pow(abs((u+1.42)*28.),2.))*smoothstep(-.65,-.37,v);
 float strip=(1.-smoothstep(.045,.075,abs(u-1.6+v*.14)))*smoothstep(-.36,.2,v);
 float beam=exp(-pow(abs((v-.72-.07*R.x)*16.),2.))*smoothstep(-.9,.12,R.z);
 float bands=.67*exp(-pow(abs((v+.54-.1*R.x)*13.),2.))+.88*exp(-pow(abs((v-.35+.12*R.x)*28.),2.));
 vec3 glints=vec3(.58,.76,1.)*(pane+cool*1.2)+vec3(1.,.87,.7)*(strip+beam+bands*.65);
 float shine=max(glints.b,glints.r);
`
export function optics(kind,hot=false){
 const fluid=kind.includes('liquid'),back=kind==='liquid-back',bead=kind==='bead',foot=kind==='foot'
 const m=new T.MeshPhysicalMaterial({name:kind,color:fluid?0xff709f:0xfffcf8,
  roughness:.067,metalness:0,transparent:true,opacity:fluid?back?.74:.18:foot?.28:.16,depthWrite:false,
  side:back||kind==='inner'?T.BackSide:T.FrontSide,envMapIntensity:1.34,specularIntensity:1.4})
 m.customProgramCacheKey=()=>kind+hot
 m.onBeforeCompile=s=>{
  const varyings='varying vec3 localMM; varying float fromBelow;\n'
  s.vertexShader=varyings+s.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\nlocalMM=position;fromBelow=smoothstep(.08,.74,-modelViewMatrix[1].z);')
  s.fragmentShader=varyings+s.fragmentShader.replace('#include <opaque_fragment>',light+`
  float flash=smoothstep(.7,2.8,max(max(outgoingLight.r,outgoingLight.g),outgoingLight.b));
  ${bead?`
   vec2 b=N.xy-vec2(.33,.49);
   float spot=exp(-33.*dot(b,b));
   vec3 pearl=vec3(1.,.073,.275);
   float crescent=pow(max(0.,dot(N,normalize(vec3(-.68,.5,.55)))),34.);
   outgoingLight=.008*outgoingLight+pearl*(.53+f*3.4+max(-N.y,0.)*1.16)+spot*7.+glints*.44+vec3(1.,.73,.67)*crescent*2.3;
   diffuseColor.a=clamp(.71+f*3.2+spot*1.5+shine*.6+flash*.23,.12,.995);
  `:fluid?`
   float top=smoothstep(.47,.97,abs(N.y));
   float height=clamp(localMM.y/${hot?'26.':'54.'},0.,1.);
   float halo=exp(-pow(abs(2.9*(height-.68)),2.))*exp(-.002*localMM.x*localMM.x);
   vec3 ruby=mix(vec3(.87,.009,.093),vec3(1.55,.21,.54),.11+${hot?'.82':'.68'}*halo);
   float rim=smoothstep(.68,.99,1.-height)*1.2+smoothstep(.9,1.,height)*.55;
   outgoingLight=ruby*(.30+height*.20+f+rim*.67)+glints*.18+vec3(.21,.015,.08)*top;
   float meniscus=pow(1.-abs(dot(V,N)),3.)*top;
   outgoingLight+=vec3(1.45,.44,.55)*meniscus+top*glints*.68;
   ${hot?'outgoingLight+=vec3(.4,.0,.032)*(1.-top);outgoingLight.gb*=.65;':''}
   diffuseColor.a=clamp(${back?'.86':hot?'.165':'.11'}+f*.65+top*.39+shine*.15+meniscus*.28,.05,.98);
  `:`
   vec3 warm=vec3(.76,.55,.42);
   vec3 edge=mix(warm,vec3(.54,.68,.95),.38-.35*R.x);
   float r=f*(.57+.43*sin(16.*R.y-5.*R.z));
   float caustic=pow(abs(sin(2.5*R.y+R.x*.8-1.4)),14.);
   float keySpec=smoothstep(.56,.94,R.y)*smoothstep(.1,.65,R.x);
   float cut=pow(abs(sin(8.*N.y+.62*R.x)),6.);
   outgoingLight=glints*2.05+.009*outgoingLight+edge*(.009+.055*r)+flash*.58+keySpec*3.3;
   outgoingLight+=vec3(1.,.032,.106)*caustic*abs(N.y)*${hot?'.82':'.16'};
   float bounce=pow(abs(sin(9.*R.y+R.x*.62)),18.)*(1.-smoothstep(1.,${hot?'5.2':'7.4'},localMM.y));
   outgoingLight+=vec3(1.8,.34,.54)*bounce;
   ${hot?'outgoingLight+=vec3(.31,.003,.031)*(1.-smoothstep(1.,5.,localMM.y));':''}
   diffuseColor.a=clamp(${foot?'.084':'.009'}+(.38+.38*cut)*f+.72*shine+.38*flash+.13*abs(N.y)+keySpec*.53,.009,.98);
   diffuseColor.a*=1.-.84*fromBelow*smoothstep(29.,37.,localMM.y);
   ${hot?`vec3 footPoint=localMM;
   vec3 heelColour=vec3(1.1,.012,.087);
   ${heelOptics}`:''}
  `}
  #include <opaque_fragment>`)
 }
 return m
}
export function ruby(charm,hot=false){
 charm.traverse(o=>{
  if(!o.isMesh)return
  const m=o.material
  if(/enamel|lacquer/i.test(m.name)){
   const j=/pomegranate/i.test(m.name)?1:/garnet/i.test(m.name)?.46:.74
   m.color.setRGB((hot?.99:.45)*j,.001,.009*j)
   if(hot)m.emissive.setRGB(.14*j,.0001,.001)
   m.roughness=.235;m.metalness=.22;m.envMapIntensity=.57
   // The supplied 1.72 mm enamel cells have real bevels. A slight crown
   // gives each cell its own reflected strip as the camera moves.
   if(/enamel/i.test(m.name))m.onBeforeCompile=s=>{
    s.vertexShader='varying vec3 tilePoint;\n'+s.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\ntilePoint=position*1000.;')
    s.fragmentShader='varying vec3 tilePoint;\n'+s.fragmentShader.replace('#include <opaque_fragment>',`
     vec2 grid=vec2(tilePoint.x+9.46,-tilePoint.y-2.65)/1.72;
     vec2 cell=floor(grid);
     float shade=fract(sin(dot(cell,vec2(71.43,12.43)))*211.1);
     vec2 facet=fract(grid)*2.-1.;
     float rim=smoothstep(.72,.985,max(abs(facet.x),abs(facet.y)));
     float insetLight=clamp(1.01-.12*dot(facet,facet)-.40*rim,.15,1.);
     vec3 L=reflect(-normalize(vViewPosition),normal);
     float gloss=exp(-pow(abs(facet.y+facet.x*.32+.69+L.y*.76)*8.,2.));
     float catchLight=pow(max(0.,1.-abs(L.x+.038*tilePoint.x-.23*shade-.12)),9.);
     float ramp=mix(.74,1.28,shade)*(.94+.14*facet.x-.16*facet.y);
     outgoingLight=outgoingLight*insetLight*ramp+vec3(.88,.25,.25)*gloss*catchLight*.65;
     outgoingLight+=vec3(.74,.009,.055)*pow(max(0.,facet.y),4.)*(1.-rim)*(.36+shade);
     #include <opaque_fragment>`)
   }
  }else{m.envMapIntensity=1.2}
 })
}
