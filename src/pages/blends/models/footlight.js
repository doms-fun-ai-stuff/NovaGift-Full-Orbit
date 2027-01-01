import * as T from 'three'

// The lowest point rolls around the outer bevel. Rows are [height, radius] in mm.
// Only the bottom 3 mm can meet the tabletop within either bottle's bank range.
export function heelHeight(rows,angle){
 const s=Math.abs(Math.sin(angle)),c=Math.cos(angle)
 let lift=0
 for(const [y,r] of rows){
  if(y>3)break
  lift=Math.max(lift,r*s-y*c)
 }
 return lift+.035
}

// Project the base, not the camera, onto the table. All colour fades within
// 3 mm of the 20 mm glass wall. Only soft neutral occlusion extends past it.
export function footlight(scene,model,green){
 const flask=model.flask
 const cork=green?flask.getObjectByName('Stopper'):null
 const corkPos=new T.Vector3()
 const uniforms={
  bank:{value:0},lift:{value:0},cap:{value:corkPos},
  tint:{value:new T.Color(green?0x89d737:0xff4274)},
  radius:{value:green?17.1:15.7}
 }
 const material=new T.ShaderMaterial({
  transparent:true,depthWrite:false,toneMapped:false,uniforms,
  vertexShader:`
    varying vec2 mm;
    varying vec4 clip;
    void main(){
      mm=vec2(position.x,-position.y);
      clip=projectionMatrix*modelViewMatrix*vec4(position,1.);
      gl_Position=clip;
    }`,
  fragmentShader:`
    varying vec2 mm;
    varying vec4 clip;
    uniform float bank,lift,radius;
    uniform vec3 tint,cap;
    float bell(float x){return exp(-x*x);}
    void main(){
      vec2 p=vec2(mm.x/cos(bank),mm.y);
      float r=length(p);
      vec2 d=p/max(r,.001);
      float h=max(0.,lift+sin(bank)*p.x);
      float proximity=exp(-.22*h);
      // A diffuse shadow behind the key light and a tighter contact crescent.
      vec2 offset=(mm+vec2(5.+bank*12.,2.5))/vec2(19.+lift*.48,16.);
      float shade=.46*exp(-dot(offset,offset));
      shade+=.36*proximity*(1.-smoothstep(13.,21.6,r));
      float support=bell((r-radius-.35)/(1.32+.28*h))*proximity;
      shade+=.33*support+.22*proximity*bell((r-17.6)/2.65);
      shade*=1.-smoothstep(30.,43.,length(mm));
      // The stopper casts a separate, increasingly sharp shadow as it lands.
      float gap=max(cap.y,0.);
      float cr=length(mm-cap.xz);
      float corkShadow=exp(-.15*gap)*(.33*bell(cr/9.2)+.40*(1.-smoothstep(7.,9.65+gap*.34,cr)));
      shade=clamp(shade+corkShadow,0.,.9);
      // Two diffused, interrupted arcs refracted by the rolled glass foot.
      float key=dot(d,vec2(-.936,.352));
      float arc=pow(max(0.,key),4.)+.34*pow(max(0.,-key),7.);
      float band=radius+2.95+.78*d.y+.46*d.x*d.y;
      float blur=max(.68,fwidth(r))+.42*h;
      float pool=(.12*bell((r-14.)/5.)+.45*arc*bell((r-band)/blur)
          +.16*arc*bell((r-band+2.15)/(.67*blur)))*(.22+.78*proximity);
      pool*=(1.-smoothstep(19.3,22.9,r))*smoothstep(5.,13.,r)*(1.-.81*support);
      float alpha=shade+(1.-shade)*pool;
      vec3 ink=mix(vec3(.003,.002,.005),tint,clamp(pool/max(.001,alpha),0.,1.));
      vec2 edge=1.-abs(clip.xy/clip.w);
      alpha*=smoothstep(0.,.145,min(edge.x,edge.y))*smoothstep(0.,24.,cameraPosition.y);
      gl_FragColor=vec4(ink,alpha);
      #include <colorspace_fragment>
    }`
 })
 const floor=new T.Mesh(new T.PlaneGeometry(110,92),material)
 floor.name='Glass foot and stopper contact'
 floor.rotation.x=-Math.PI/2
 floor.renderOrder=-19
 floor.visible=!scene.userData.cutout
 scene.add(floor)
 return {
  update(){
   const {x,y,z}=flask.position
   floor.position.set(x,0,z)
   uniforms.bank.value=flask.rotation.z
   uniforms.lift.value=y
   if(cork){
    cork.getWorldPosition(corkPos)
    corkPos.x-=x;corkPos.z-=z
   }else corkPos.set(0,1000,0)
  },
  dispose(){scene.remove(floor);floor.geometry.dispose();material.dispose()}
 }
}

// Internal reflection in the glass heel. Sample the studio windows in reflection
// space, but keep the bevel and the colour bounced from the liquid in local mm.
export const heelOptics=`
  float wallRadius=length(footPoint.xz);
  float heelMask=(1.-smoothstep(3.6,6.1,footPoint.y))*smoothstep(10.,16.,wallRadius);
  float lineWidth=clamp(fwidth(footPoint.y),.095,.48);
  float lens=exp(-pow(abs(footPoint.y-2.35+.26*R.x)/(.44+lineWidth),2.));
  float lip=exp(-pow(abs(footPoint.y-.52)/(.17+lineWidth),2.));
  float flank=pow(abs(R.x*.89+R.y*.22),6.);
  float windowEdge=pow(max(0.,dot(R,normalize(vec3(-.77,.26,.58)))),16.)
                  +.68*pow(max(0.,dot(R,normalize(vec3(.86,-.38,.32)))),24.);
  float bounceBand=heelMask*(.09+.36*lens+.61*flank);
  float glimmer=heelMask*(lip*(.18+.57*abs(R.x))+windowEdge*(1.12+.43*lens));
  // The narrow return below the polished rim alternates dark and bright
  // as it catches the studio panels. Filter the edge at small pixel sizes.
  float recess=heelMask*exp(-pow(abs(footPoint.y-1.24+.21*R.y)/(.24+lineWidth),2.));
  float heelGlint=heelMask*exp(-pow(abs(footPoint.y-3.32-.32*R.y)/(.12+lineWidth),2.));
  float fillet=recess*(.68-.47*R.x);
  outgoingLight*=1.-.68*fillet;
  glimmer+=heelGlint*(.21+.62*max(0.,-R.x));
  outgoingLight+=heelColour*bounceBand+vec3(1.4,1.24,1.14)*glimmer;
  diffuseColor.a=min(.987,diffuseColor.a+.23*bounceBand+.38*glimmer+.25*fillet);
`
