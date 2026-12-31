/** Original scenes from the NovaGift Pass Kit, source/artwork.js. One cycle is 8s. */
const PassArt=(()=>{
 const {PI,sin:S,cos:C,abs:A,max:M,min:m,floor:F,pow:P,sqrt:root,exp,atan2,hypot}=Math,T=2*PI;
 const limit=x=>m(1,M(x,0)),mix=(x,y,t)=>x+(y-x)*t,frac=x=>x-F(x);
 function ease(x,l=0,r=1){let a=limit((x-l)/(r-l));return a*a*(3-2*a)}
 function rng(s){return ()=>((s=(Math.imul(1664525,s)+1013904223)>>>0)/4294967296)}
 function off(n,h=n){
   let c=document.createElement('canvas');
   if(c.width!==n)c.width=n;if(c.height!==h)c.height=h;
   return [c,c.getContext('2d')];
 }
 const Color=(c,x,y,X,Y,list)=>ramp(c.createLinearGradient(x,y,X,Y),list);
 const radial=(c,x,y,r,list)=>ramp(c.createRadialGradient(x,y,0,x,y,r),list);
 function ramp(l,v){v.forEach((z,i)=>typeof z=='string'?l.addColorStop(i/(v.length-1),z):l.addColorStop(z[0],z[1]));return l}
 const silver=['#363454','#94a7dd','#faf8ff','#f4ffff','#8794bf','#4b547e','#12132c','#ced9ff'];
 const gold=['#623315','#f0aa52','#fff6ce','#ffffff','#ffc469','#7b4433','#d08a48','#fff7c0'];
 function orb(g,x,y,r,b,line,w=1){
   g.beginPath();g.arc(x,y,r,0,T);if(b){g.fillStyle=b;g.fill()}if(line){g.lineWidth=w;g.strokeStyle=line;g.stroke()}
 }
 function soft(g,x,y,r,col){orb(g,x,y,r,radial(g,x,y,r,[col,col.slice(0,7)+'00']))}
 function shade(g,x,y,a,b,alpha){
   g.save();g.translate(x,y);g.scale(a,b);g.globalAlpha*=alpha;orb(g,0,0,1,radial(g,0,0,1,['#130942ee','#170a56aa','#0f084600']));g.restore()
 }
 function path(g,list,b,line,w=1){
   g.beginPath();g.moveTo(...list[0]);for(let i=1;i<list.length;i++)if(list[i].length===2)g.lineTo(...list[i]);else g.bezierCurveTo(...list[i]);
   if(b){g.closePath();g.fillStyle=b;g.fill()}if(line){g.lineWidth=w;g.strokeStyle=line;g.stroke()}
 }
 function star(g,x,y,s,ang=0,color='#f6fbff',glow='#a6ebff'){
   if(s<=.02)return;g.save();g.translate(x,y);g.rotate(ang);g.scale(s,s);
   soft(g,0,0,1.45,glow+'92');soft(g,0,0,.57,glow+'e0');
   g.beginPath();g.moveTo(.95,0);
   for(let i=0;i<4;i++){g.quadraticCurveTo(.057,.057,0,.95);g.rotate(T/4)}
   g.fillStyle=color;g.fill();g.restore()
 }
 function plate(g,x,y,r,cols=silver,ang=.4){
   let a=r*C(ang),b=r*S(ang);orb(g,x,y,r,Color(g,x-a,y-b,x+a,y+b,cols),'#221c4288',.39)
 }
 function bar(g,x1,y1,x2,y2,w,cols=silver){
   let r=atan2(y2-y1,x2-x1),a=w*S(r)/2,b=w*C(r)/2;
   path(g,[[x1,y1],[x2,y2]],null,Color(g,x1+a,y1-b,x1-a,y1+b,cols),w)
 }
 function vinylTexture(n){
   let [c,g]=off(n),d=g.createImageData(n,n),buf=d.data,seed=rng(445);
   for(let j=0;j<n;j++)for(let i=0;i<n;i++){
    let x=(i+.5)/n*2-1,y=(j+.5)/n*2-1,r=root(x*x+y*y);if(r>1)continue;
    let a=atan2(y,x),idx=(j*n+i)*4,band=r<.397||A(r-.542)<.005||A(r-.715)<.006||A(r-.829)<.004||r>.966;
    let U=(r*109+S(r*235)*.09+S(a)*.054)*T,g0=.5+.5*S(U),g1=.5+.5*C(387*r+.8*C(a));
    let glint=band?.29:(.26+.47*g0+.21*g1+.06*C(4000*r));
    const spot=(w,a)=>P(M(0,C(a)),w);
    let s1=spot(26,2*(a-.39)+.31*r),s2=spot(12,2*(a+1.07)-.26*r),s3=spot(5,2*(a+.67)-.28*r);
    let h=spot(45,2*(a-.14)+.08*r),em=(.97+.2*C(a+2.1))*glint;
    let v=7+glint*13+2.1*seed()+7.3*C(2*a+1.6)+2*C(34*r);
    let top=spot(7,2*a+2.92)*.6;
    buf[idx]=v+em*(s1*62+s2*50+s3*140+top*132+h*29);
    buf[idx+1]=v+3+em*(s1*176+s2*98+s3*55+top*63+h*53);
    buf[idx+2]=v+16+em*(s1*290+s2*233+s3*149+top*159+h*126);
    buf[idx+3]=255
   }g.putImageData(d,0,0);return c
 }
 function vinyl(n){
  const c=vinylTexture(m(1050,M(560,n)));
  function draw(g,t,rx,ry){
    const play=ease(t,.025,.16)*(1-ease(t,.84,.977));
    const theta=T*(3*t-.127*S(t*T));let a=T*t;
    let yaw=.12*S(a)+rx,pitch=.39+.128*C(a-.6)+ry;
    g.save();g.translate(-5,4+3*S(a-.4));g.rotate(-.16);
    shade(g,0,82,97,22,.49);
    g.transform(C(yaw),.08*S(a),-.023*C(a),C(pitch),0,0);
    const steel=Color(g,-100,10,100,-30,['#15152e','#d3dcff','#16192e','#3b5076','#89ebff','#363567','#e1fdff','#2e2164']);
    orb(g,0,4.1,98,'#101029','#5d529d',.8);
    orb(g,0,2.1,98.35,steel);
    orb(g,0,.35,97.7,'#080a20','#3d4691',.65);
    g.save();g.rotate(.128*S(a-.34)+.053*C(2*a));g.drawImage(c,-97,-97,194,194);g.restore();
    orb(g,0,0,96.7,null,steel,1);
    for(let r of [37,39,52.9,69,80,94,95])orb(g,0,0,r,null,'#b2d9ff59',.35);
    g.save();
    g.rotate(theta);
    for(let j=0;j<6;j++){
      g.beginPath();g.arc(0,0,45+j*8.3,.88*j,.88*j+.37+j*.056);g.strokeStyle='#d3f9ff3f';g.lineWidth=.6;g.stroke();
    }
    let label=Color(g,-27,-23,26,26,['#ffedd2','#ffad74','#ff4875','#c72b5c','#570b52']);
    orb(g,0,0,34.9,'#0d0b23','#ede8ffa8',.76);orb(g,0,0,33.7,label);
    orb(g,0,0,30.7,null,'#fff0c8b0',.58);
    orb(g,0,0,24.8,null,'#2b144750',.72);
    for(let j=0;j<76;j++){g.rotate(T/76);g.fillStyle=j%19===0?'#fffbe1':'#ffebc493';g.fillRect(-.46,26,.92,j%19===0?3.5:1.7)}
    // A printed radial label around the spindle.
    for(let i=0;i<12;i++){g.rotate(T/12);g.fillStyle='#300f3d';g.fillRect(-1.55,8,3.1,i%3===0?12:8)}g.restore();plate(g,0,0,3.45);orb(g,0,0,1.4,'#131026');
    // The rotating surface is lit from fixed studio lights. The arm follows the same pivot in both directions.
    let rot=-.175+.635*play+.092*ease(t,.17,.85)*play;
    g.save();g.translate(89,-55);g.rotate(rot);

    g.save();g.translate(-2,5+6*(1-play));g.lineJoin='round';
    path(g,[[0,-16],[0,65],[-8,87],[-9,94]],null,'#01011ab0',9);g.restore();
    plate(g,0,1,13.2,silver,.72);orb(g,0,1,10.9,'#1b1d3e');
    bar(g,0,-19,0,64,5);bar(g,0,-16,0,-8,10);bar(g,0,-22,0,-16,13.2,gold);
    plate(g,0,0,8.3,silver,-.7);orb(g,0,0,5.2,'#1b1732');plate(g,0,0,3,gold);
    bar(g,0,56,0,61,6.3,gold);bar(g,0,63,-9,84,5);plate(g,.04,63,2.65);
    g.translate(-7.4,78);g.rotate(.37);let hi=Color(g,-7,0,6,0,gold);
    g.fillStyle='#070a1f';g.fillRect(-6.6,-2,13.2,18);g.fillStyle=hi;g.fillRect(-6,-4.1,12,16.4);
    g.fillStyle='#272339';g.fillRect(-4,1,8,8);g.fillStyle='#fb567b';g.fillRect(-4,12.4,8,3);
    bar(g,5,-1,15,2,1.84);g.restore();
    star(g,-71,-66,1+7*P(M(C(2*a+.2),0),10),-.31);
    g.restore()
  }
  return draw
 }


 function skyline(n){
  const size=m(880,M(490,n)),[c,b]=off(size),den=size/244;
  function skylineLayer(seed,layer,glow){
    const [pc,h]=off(size),r=rng(seed);
    h.setTransform(den,0,0,den,size/2,size/2);
    let line=[5,16,30][layer],x=-117,fh=[1.3,2.3,3.45][layer];
    const win=['#9267ec','#93c3ff','#ffe494','#fff6e7','#ffa37a'];
    while(x<118){
     let w=(2.8+7.5*r())*(layer===2?1.21:.86);
     let top=line-(.51+r()*.53)*([32,40,25][layer]+(x<0?5:15)*r())*(.65+.32*A(x/90));
     if(layer===1&&x>14&&x<64)top-=r()*23;
     if(layer===1&&x<-43&&x>-72)top-=r()*13;
     if((x>-38&&x<-14)||(layer===2&&x<-36&&x>-61))top+=layer===2?15:9;let wall=x+w*.61;let shape=F(6*r()),taper=shape===0?4:0,high=shape===1?5:0;
     if(!glow){
      const sides=[['#6733a4','#bd5a9b'],['#2b2378','#442097'],['#100c42','#171858']][layer];
      h.fillStyle=Color(h,x,top,x,31,sides);h.fillRect(x,top,w,31-top);
      h.fillStyle=['#472a86','#151756','#090d35'][layer];h.fillRect(wall,top,w*.39,31-top);
      h.fillStyle='#ffa99999';h.fillRect(x,top,.49,31-top);
      if(high){h.fillRect(x+w*.24,top-1.15,w*.54,1.15);h.fillRect(wall,top-4,.35,4)}
      if(taper){path(h,[[x,top+.04],[x+w,top-.1],[wall,top-3]],sides[0])}
      if(shape===3){h.fillStyle='#70c0ff94';h.fillRect(x+w-.64,top,.56,29-top)}
     }
     const step=layer?1.66:1.35;
     for(let y=top+1;y<line+1;y+=step){
      for(let j=x+.6;j<x+w-.73;j+=1.36){
       let p=r(),color=win[F(r()*win.length)];
       if(glow&&p<.38){h.fillStyle=color;h.globalAlpha=.48+r()*.52;h.fillRect(j,y,layer?.76:.5,.66);h.globalAlpha=1}
       else if(p<.38)r()
      }
     }
     x+=w-.15;
    }
    return pc
  }
  const layers=[0,1,2].map(j=>[skylineLayer(185+j*33,j,0),skylineLayer(185+j*33,j,1)]);
  let rand=rng(94);const dust=Array.from({length:88},()=>[(rand()-.5)*208,-112+rand()*104,.16+rand()*.64,rand()*T]);
  const lights=Array.from({length:56},()=>[rand()*192-96,rand(),rand()*T]);
  function tower(g,t){
    g.save();g.translate(-23.6,0);
    let metal=Color(g,-5,0,5,0,['#31174b','#fda58d','#45307d','#2d1964','#100c48']);
    path(g,[[-5.54,26],[-3.2,14,-2,-21,-1.3,-42],[1.23,-42],[2,-16,2,10,5.25,27]],metal);
    path(g,[[-3.33,24],[-1,-39],[0,-39],[-1.05,25]],'#b996fb');
    path(g,[[-1.14,-48],[-.75,-64],[.74,-64],[1.22,-48]],'#20164e');
    g.fillStyle='#110c44';g.fillRect(-.5,-82,1,19);g.fillStyle='#ffce8b';g.fillRect(-.51,-80,.52,17);
    for(let j=0;j<4;j++){g.fillStyle='#ef506a';g.fillRect(-.53,-80+3*j,1.05,1.35)}
    orb(g,0,-82,.54,'#ffffff');soft(g,0,-82,3.8+2.5*C(t*4),'#ff879bde');
    for(let [y,r,h] of [[-62,2.1,2],[-47.2,7.16,4.3]]){
     path(g,[[-r,y],[r,y],[r*.72,y+h],[1.2,y+h+1],[-1.2,y+h+1],[-r*.78,y+h]],'#0f0d3b');
     path(g,[[-r,y],[-r*.52,y-1.8],[r*.46,y-1.8],[r,y]],'#513079');
     g.fillStyle='#fff3be';g.fillRect(-r,y,r*2,.62);
     g.fillStyle='#ef8797';g.fillRect(-r*.89,y+h*.57,r*1.78,.72);
    }
    g.restore();
    // Stadium shell beside the tower
    g.fillStyle=Color(g,-45,7,-45,30,['#ffd2c7','#7b86de','#262057','#0d123d']);
    g.beginPath();g.ellipse(-46,24,18,12,0,PI,T);g.fill();
    for(let k=0;k<7;k++){let r=k*.27;path(g,[[-64.1,24],[-58,9+r*4,-35,9+r*4,-27.9,24]],null,'#252066a6',.52)}
    g.fillStyle='#121037';g.fillRect(-63,23,38,5);
  }
  return function (g,u,rx,ry){
   const t=T*u,night=.5-.5*C(t-.35),par=S(t)*1.5+rx*10;
   g.save();g.translate(0,1.6*C(t));shade(g,0,91,73,16,.36);soft(g,0,0,121,'#6076ff33');
   b.setTransform(den,0,0,den,size/2,size/2);
   let sky=Color(b,0,-104,0,34,[[0,'#171269'],[.23,'#7039bd'],[.46,'#f36194'],[.68,'#ff9b61'],[.87,'#ffd889'],[1,'#fc789c']]);
   b.fillStyle=sky;b.fillRect(-122,-122,244,244);
   b.globalAlpha=night;
   b.fillStyle=Color(b,0,-102,0,32,['#080628','#1e1464','#462ba2','#a247ca','#fe86b5']);
   b.fillRect(-122,-122,244,244);b.globalAlpha=1;
   for(let [x,y,r,p] of dust){
    b.globalAlpha=(.24+.76*night)*(.59+.4*S(p+t*2));
    orb(b,x+par,y,r,'#f5faff')
   }b.globalAlpha=1;
   let sy=-21+45*night,sx=16+par*.5;
   soft(b,sx,sy,64,'#ffbe4ebb');
   orb(b,sx,sy,27.5,Color(b,0,sy-28,0,sy+28,['#ffffdb','#ffdc7c','#ff9878']));
   for(let j=0;j<11;j++){
    let x=58*S(16*j)+9*C(t+j),y=-18-j*3.2;
    b.fillStyle=Color(b,x-36,y,x+36,y,['#ffbbd300','#ffdec4a2','#ffdec400']);b.fillRect(x-39,y,78,.36+1.18*A(S(551*j)))
   }
   let my=-40-night*29; b.save();b.globalAlpha=ease(night,.29,.75);soft(b,42,my,26,'#b0bdff60');
   b.translate(42,my);b.rotate(-.6);b.beginPath();b.arc(0,0,6.7,-1.36,1.36,true);b.bezierCurveTo(-5.1,4.91,-5.1,-4.91,1.4,-6.55);b.fillStyle='#fff4ce';b.fill();b.restore();
   star(b,-52+par,-60,2+2*S(3*t+.22),0);
   // A tiny aircraft and fading contrail.
   let travel=frac(u+.05);
   let ax=-114+294*travel,ay=-41-52*travel;
   path(b,[[ax-46,ay+8],[ax,ay]],null,Color(b,ax-46,ay+8,ax,ay,['#ffd2cb00','#fff6e7a0']),.8);
   orb(b,ax,ay,.85,'#fff5c8');star(b,ax,ay,2.2+1.5*C(5*t),0);
   for(let i=0;i<3;i++){
    let x=(i-.74)*par;
    b.drawImage(layers[i][0],x-122,-122,244,244);
    b.globalAlpha=.24+.76*night;
    b.drawImage(layers[i][1],x-122,-122,244,244);b.globalAlpha=1;
    if(i===1)tower(b,t)
   }
   b.fillStyle='#130e3c';b.fillRect(-109,29,218,4);
   for(let [x,sz,p] of lights){
    b.globalAlpha=.7+.3*S(t*3+p);
    let y=27+sz*3;b.fillStyle=sz>.5?'#ffbc79':'#a5ffff';b.fillRect(x,y,1.24,.83);
    if(sz>.68)soft(b,x,y,2.5,'#ffac52e6')
   }b.globalAlpha=1;
   const r=101;
   g.save();g.beginPath();g.arc(0,0,r,0,T);g.clip();g.drawImage(c,-122,-122,244,244);
   g.fillStyle=Color(g,0,30,0,105,['#643eac','#8043c2','#30246b','#0d1550']);g.fillRect(-110,31,220,85);
   for(let j=0;j<148;j++){
    let v=j*.5,y=31+v,dist=1+v/67,offx=(6*S(t*2+v*.64)+3*C(3*t+v*.96)+6*C(t+14*v))*dist*.43;
    let refY=F((152-v*1.04+1.9*C(t+v*.82))*den);
    g.globalAlpha=.86-.48*v/76;
    g.drawImage(c,0,refY,size,2.2*den,-122+offx,y,244,1);
    let xx=sx+offx*2.4+9*S(1.31*j+t*2),w=(1+.71*C(j*2.75+t*3))*16*(1-v/84);
    g.globalAlpha=(1-night*.86)*(.62+.32*S(j*5.11+t*2));
    g.fillStyle=j%4?'#ff9660':'#fff3a1';g.fillRect(xx-w*.5,y,w,.68);
    g.globalAlpha=.18+.17*C(t*3+j);
    g.fillStyle='#eabafe';g.fillRect(78*C(j*2)+offx,y,(2+v*.18)*(.74+.43*S(j*3.49)),.63)
   }g.globalAlpha=1;
   g.restore();orb(g,0,0,r,null,Color(g,-100,-95,100,83,['#fff4f8','#d7abed82','#e08acc8e','#fff5ba']),.89);
   star(g,-91,43.8,1+5*P(M(0,C(2*t-2.2)),16),-.2);
   g.restore()
  }
 }


 const rgb=(v)=>'rgb('+v.map(x=>m(255,M(F(x),0))).join(',')+')';
 const cross=([a,b,c],[x,y,z])=>[b*z-c*y,c*x-a*z,a*y-b*x];
 function unit(v){let q=hypot(...v)||1;return v.map(x=>x/q)}
 const sub=(p,q)=>p.map((x,i)=>x-q[i]);
 const dot=(p,q)=>p[0]*q[0]+p[1]*q[1]+p[2]*q[2];
 const blend=(p,q,t)=>p.map((x,i)=>mix(x,q[i],t));
 function normal(a,b,c){let n=unit(cross(sub(b,a),sub(c,a)));return n[2]<0?n.map(x=>-x):n}
 const frost=[[9,15,80],[11,42,160],[35,66,220],[74,151,251],[182,243,255],[254,252,255]];
 const indigo=[[1,4,34],[6,14,64],[2,42,141],[25,113,241],[93,211,255],[247,248,255]];
 const auric=[[48,18,17],[139,64,12],[231,145,39],[255,204,105],[255,239,169],[255,255,251]];
 function shadeFx(pal,s){
  let k=limit(s)*4.999,j=F(k);
  let a=pal[j],b=pal[j+1];return rgb([mix(a[0],b[0],k-j),mix(a[1],b[1],k-j),mix(a[2],b[2],k-j)])
 }
 function diamond(g,x,y,r,t){
   g.save();g.translate(x,y);g.rotate(.3*t);
   for(let k=0;k<12;k++){
     let a=k*T/12,f=r*C(a),h=r*S(a),i=r*C(a+T/12),j=r*S(a+T/12);
     let p=[f,h],q=[i,j],l=[(i+f)*.28,(h+j)*.28];
     path(g,[p,q,l],shadeFx(frost,.59+.4*S(a*7+t*3)));
     path(g,[[0,0],p,l],shadeFx(frost,.79+.23*S(a*2+t*3)));
     path(g,[[0,0],q,l],shadeFx(frost,.85+.16*C(a*5+t*3)))
   }g.restore()
 }
 function clover(n){
  const N=28,L=76;
  function gen(u,r,h){
    let x=37.4*S(u)**3,y=-(13*C(u)-5*C(2*u)-2*C(3*u)-C(4*u))*2.90-58;
    return [x*r,(y+60)*r-60,h]
  }
  let girdle=Array.from({length:N},(_,j)=>gen(T*j/N,.998,4));
  let crown=girdle.map((q,j)=>gen(T*(j+.5)/N,.748,13));
  let table=Array.from({length:14},(_,j)=>gen(T*j/14,.486,17));
  let rim=Array.from({length:L},(_,j)=>gen(T*j/L,1.097,2));
  let edge=rim.map((q,j)=>gen(T*j/L,1.058,5));
  let inner=rim.map((q,j)=>gen(T*j/L,1.005,2.5));
  let blades=Array.from({length:4},(_,k)=>({k}));
  function face(g,ps,col,stroke=0){
    g.beginPath();for(let i=0;i<ps.length;i++)g.lineTo(ps[i][0],ps[i][1]);g.closePath();
    g.fillStyle=col;g.fill();if(stroke){g.lineWidth=stroke;g.strokeStyle=col;g.stroke()}
  }
  return (g,u,rx,ry)=>{
    let t=T*u,ay=.25*S(t+.62)+rx,ax=-.1+.25*S(t*2)+ry,az=-PI*.25+.105*S(t-.3);
    let ca=C(ax),sa=S(ax),cb=C(ay),sb=S(ay),cc=C(az),sc=S(az);
    function view(x,y,z){
      let y1=y*ca-z*sa,z1=y*sa+z*ca,x1=x*cb+z1*sb,Y=x1*sc+y1*cc,X=x1*cc-y1*sc,Z=z1*cb-x*sb,r=1+Z*.00069;
      return [X*r,Y*r,Z]
    }
    g.save();g.translate(0,3*C(t));shade(g,0,84,86,14,.48);
    let start=frac(u+.69);
    for(let leaf of blades){
      let k=leaf.k,local=start-k*.035;
      let close=ease(local,.035,.24)*(1-ease(local,.24,.49));
      let theta=k*PI*.5+.024*S(t+k)+.036*close, c=C(theta),s=S(theta);
      let fold=.91*close+.1+.059*C(t*2+k*1.7),cf=C(fold),sf=S(fold),tilt=.108*S(t*2+k);
      function map([x,y,z]){
        let y1=y*cf+z*sf-3.4*close,z1=-y*sf+z*cf+x*tilt;
        return view(x*c-y1*s,x*s+y1*c,z1)
      }
      leaf.map=map;leaf.z=map([0,-50,5])[2];
    }
    blades.sort((a,b)=>a.z-b.z);
    for(let {map,k} of blades){
      let outside=rim.map(map),ridge=edge.map(map),inside=inner.map(map);
      let bottom=rim.map(([x,y,z])=>map([x,y,-4]));
      face(g,bottom,'#6c3c15');
      for(let j=0;j<L;j++){
        let l=(j+1)%L;
        let a=outside[j],b=outside[l],h=bottom[l],z=bottom[j];
        if((b[0]-a[0])*(h[1]-a[1])-(b[1]-a[1])*(h[0]-a[0])>0)continue;
        let v=atan2(b[1]-a[1],b[0]-a[0]);
        face(g,[a,b,h,z],shadeFx(auric,.41+.263*S(6*v+.73*C(t))+.32*C(v*13)),.36)
      }
      face(g,outside,'#d9a955');face(g,inside,'#041438');
      for(let j=0;j<L;j++){
       let l=(j+1)%L;
       let v=atan2(outside[l][1]-outside[j][1],outside[l][0]-outside[j][0]);
       let lum=.49+.19*S(2*v+.9*S(t))+.22*C(5*v+1.5*S(2*t))+.18*S(12*v);
       face(g,[outside[j],outside[l],ridge[l],ridge[j]],shadeFx(auric,.18+lum),.32);
       face(g,[ridge[j],ridge[l],inside[l],inside[j]],shadeFx(auric,1.026-lum),.2);
      }
      const A1=girdle.map(map),B=crown.map(map),D=table.map(map),p=map([0,-60,16.8]);
      face(g,A1,'#05236d');let baseAngle=k*.88+S(t)*.68+S(2*t)*.73;
      function tri(a,b,c,q,f=0){
        let dir=normal(a,b,c);
        let x=dir[0]*2*dir[2],y=dir[1]*2*dir[2],z=2*dir[2]*dir[2]-1;
        let l=.35*x+.68*y+.14*z+.27*S(t+.2);
        let reflect= .13*S(5*y-2*x+1.24*S(t))+ .1*C(y*11-x*6-1.5*C(t))+.49*P(M(0,C(l*11+1)),19);
        let kick=.35*P(M(0,S(baseAngle+q*1.92+sin2)),16);
        let dark=.23+.075*S(q*17)+.082*C(q*4.21+f);
        let val=dark+reflect+kick+.14*S(baseAngle-q*2.44)+.097*f;
        let pal=f>0&&C(q*3.97)>.1?frost:indigo;
        face(g,[a,b,c],shadeFx(pal,val),.24);
      }
      let sin2=S(3*t);
      for(let j=0;j<N;j++){
        let l=(j+1)%N,h=(j+N-1)%N,z=j>>1,top=D[z];
        tri(A1[j],A1[l],B[j],j+1,.75);
        tri(B[h],A1[j],B[j],j+18,1.68);
        if(j%2===0)tri(B[h],top,B[j],j-.7,.1);
        else {
          let dnext=D[(z+1)%14];
          tri(B[h],top,B[j],j+3,.6);
          tri(top,dnext,B[j],j+20,.3);
          let mid=blend(top,dnext,.46),r=blend(mid,p,.32+.09*C(j*12));
          tri(p,r,top,j+6,.8);tri(p,r,dnext,j+.47,1.5);
          tri(top,r,dnext,j-.31,.4);
        }
      }
      let sheen=Color(g,p[0]-17,p[1]-18,p[0]+21,p[1]+16,['#b1fbff99','#4fb4ff2e','#2d25cc69','#101557c0']);
      face(g,D,sheen);

      const gg=map([-21,-78,20]),hh=map([20,-37,20]);
      let mid=.21+.105*S(2*t+k*3.47),sweep=Color(g,gg[0],gg[1],hh[0],hh[1],[[0,'#00beff33'],[mid-.1,'#6ac5ff3d'],[mid-.029,'#fbffffaa'],[mid,'#f4fbff26'],[mid+.14,'#7290ff03'],[.65,'#010a3949'],[.91,'#6fecff46'],[1,'#6aecff12']]);
      face(g,A1,sweep);
      let hh2=map([0,-60,0]);face(g,A1,radial(g,hh2[0],hh2[1],43,['#06138703','#04091700','#020c4252','#a0e3ff32']));
      for(let k=1;k<N;k+=4){
        let a=A1[k],bb=B[k],p0=B[(k+N-1)%N];path(g,[bb.slice(0,2),a.slice(0,2),p0.slice(0,2)],null,'#c7fcff84',.43)
      }

      for(let q of [.168,.526,.831]){
         let [x,y]=map(gen(T*q,1.04,4.3));plate(g,x,y,2.35,gold,.4+S(t))
      }
      let rr=((t/T+.25*k+.54)%1),v=map(gen(.848*T,1.03,5.8));
      star(g,v[0],v[1],.4+10*P(M(0,C(T*rr)),30),t*.5,'#fffdf1','#ffeab4')
    }
    plate(g,0,0,11.4,gold,.68+S(t));orb(g,0,0,8.93,'#241335');diamond(g,0,0,8.2,t*5/3);
    star(g,-4,-4,2.4+8*P(M(0,C(2*t-1)),22),0);g.restore()
  }
 }


 function glass(n){
  const W=1024,H=452;
  const [c,g]=off(n),buf=g.createImageData(n,n),out=buf.data;
  const rng1=rng(3002),noise=Float32Array.from({length:65536},()=>rng1()*2-1);
  function hz(x,y){
    let ix=F(x),iy=F(y),a=ease(x-ix),b=ease(y-iy);
    let p=ix&255,q=(ix+1)&255,r=(iy&255)<<8,s=((iy+1)&255)<<8;
    return mix(mix(noise[p+r],noise[q+r],a),mix(noise[p+s],noise[q+s],a),b)
  }
  function fb(x,y){
    let h=0,r=.58;
    for(let j=0;j<6;j++){h+=r*hz(x,y);let u=x*1.61+y*1.24;y=y*1.61-x*1.24;x=u;r*=.51}
    return h
  }
  const tex=new Uint8ClampedArray(3*W*H);
  // Map a seamless field around a spherical shell. The contour lines sit underneath a clear coat.
  const pal=[[3,4,42],[15,12,79],[48,21,131],[115,44,224],[220,93,246],[255,185,218],[255,247,231],[164,255,252],[24,187,249],[33,96,235],[45,33,169],[19,9,85],[6,4,57]];
  for(let j=0;j<H;j++)for(let i=0;i<W;i++){
    let a=T*i/W,y=(j/H-.5)*3.18,px=1.1*C(a)+.41*y,py=2.6*S(a)+3.8*y;
    let n1=fb(px+80,py+42),n2=fb(px-n1*.64+118.5,py+n1*1.4+60.3);
    let h=fb(px+112+1.6*n2,py+25+.82*n2+.91*n1);
    let z=2.4*y+.58*S(2*a)+.4*S(a)+.43*n1+.44*n2+.19*h;
    let light= .5+.5*S(3.6*z+S(y*5+a*4)+.5*C(12*z+.3*h));
    let f=(.48+.43*S(2.36*z+.63*n2+.36*h)+.08*h+.07*C(6*z)+.042*C(24*z+5*h))*12;
    let k=m(pal.length-1.001,M(f,0)),p=F(k),q=k-p;
    let w=.78+.145*light+.08*S(141*z)+.02*C(z*270)+.06*h;
    let v=26*P(.5+.5*S(98*z),6)+5.4*rng1();
    if(rng1()<.003)v+=110*rng1();
    let tx=(j*W+i)*3;
    for(let c=0;c<3;c++)tex[tx+c]=mix(pal[p][c],pal[p+1][c],q)*w+v
  }
  let N=n*n,pos=new Int32Array(N),lon=new Float32Array(N),row=new Int32Array(N),intensity=new Float32Array(N),mirror=new Float32Array(N),count=0;
  const sh=(x,l)=>exp(-x*x/l);
  for(let j=0;j<n;j++)for(let i=0;i<n;i++){
    let x=(2*i+1)/n-1,y=(2*j+1)/n-1,D=x*x+y*y;if(D>1)continue;
    let z=root(1-D),nl=limit(-.46*x-.67*y+.56*z);
    let f=P(1-z,3.4),band=sh(z-.263,.012);
    let A1=atan2(x,z)*.91,lat=Math.asin(y);
    let idx=(j*n+i)*4;
    pos[count]=idx;
    lon[count]=(A1/T+.5)*W;
    row[count]=m(H-1,M(0,F((lat/PI+.5)*H)))*W*3;
    intensity[count]=.24+.83*nl+.13*z+.21*band;
    let rim=sh(z-.11,.0037);
    let e=2*x*z,jj=2*y*z,zz=2*z*z-1;
    let box=sh(e+.53,.096)*sh(jj+.72,.03)*limit(zz*10)+sh(e+.69,.047)*sh(jj+.51,.027)*limit(zz*10);
    let stripe=sh(jj-.19*e-.22,.019)*limit(-zz*2)*limit(e*2.3);
    let refl=sh(y+.6-.2*x,.067)*sh(x+.16,.81);
    let spec=box*.72+stripe*.86+P(nl,33)*.36+.18*refl;

    mirror[count*1]=spec*229+f*227+band*19+rim*67;
    out[idx+3]=255;
    count++
  }
  function at(t){
   let off=W*t;
   for(let i=0;i<count;i++){
    let w=lon[i]+off,x=F(w),q=w-x,u=pos[i],j=row[i]+(x&(W-1))*3,b=row[i]+((x+1)&(W-1))*3,p=intensity[i],s=mirror[i];
    out[u]=mix(tex[j],tex[b],q)*p+s*.92;
    out[u+1]=mix(tex[j+1],tex[b+1],q)*p+s;
    out[u+2]=mix(tex[j+2],tex[b+2],q)*p+s*1.26+17
   }
   g.putImageData(buf,0,0);return c
  }
  return at
 }
 function planet(n){
  let globe=glass(m(665,M(238,F(n*.65))));
  const r=rng(5860),specks=Array.from({length:87},()=>[r()*T,70+42*r(),r(),T*r()]);
  function satellite(g,x,y,s,alpha,light){
   soft(g,x,y,s*2.4,'#b2eaff8a');
   orb(g,x,y,s,radial(g,x-s*.47,y-s*.44,s*1.65,light?['#ffffff','#dcfcff','#999aff','#4a206f','#ffe1ff']:['#ffffff','#ffeab3','#eead5c','#753862','#ffd39e']),'#fff5cca3',.51);
   star(g,x-s*.45,y-s*.46,s*alpha,.08);
  }
  return (g,u,rx,ry)=>{
   const t=T*u;
   shade(g,3,89,75,13,.34);
   g.save();g.translate(0,5*S(t));
   soft(g,0,0,121,'#79ceffb9');soft(g,-15,-12,99,'#eca9ffd2');
   for(let [a,b,s,p] of specks){
    let circle=a+.09*C(t+p),x=b*C(circle),y=b*S(circle);
    g.globalAlpha=.5+.41*S(2*t+p);
    if(s>.925)star(g,x,y,1.3+4.6*P(M(0,S(2*t+p)),6),.05);
    else orb(g,x,y,.19+s*.65,'#ffffff')
   }g.globalAlpha=1;
   function ring(j,front){
     let tilt=[-.49+.115*C(t),.62+.22*S(t),-.49+.115*C(t)][j]+rx*.6;
     let r=[108,95,99.5][j],ratio=[.317+.068*C(t),.32+.095*S(t),.317+.068*C(t)][j]+ry*.24;
     let angle=t*(j===1?-1:j===2?2:1)+[.12,1.68,2.859][j];
     let v=ratio*r,w=[3.66,.98,.87][j];
     g.save();g.rotate(tilt);
     let mat=Color(g,-r,-18,r,13,j===1?['#ebfaff','#90dbff','#1162f8','#ddfaff','#c0daff']:['#f6f4ff','#e2aced','#fffecf','#ce815e','#ffffeb','#ffe6b8','#a05743','#fff9e1']);
     g.beginPath();g.ellipse(0,0,r,v,0,front?0:PI,front?PI:T);
     g.strokeStyle=mat;g.lineWidth=w;g.stroke();
     if(j===0){
      g.beginPath();g.ellipse(0,-1,r-.4,v,0,front?0:PI,front?PI:T);
      g.strokeStyle='#fffced';g.lineWidth=.93;g.stroke()
     }
     if((S(angle)>=0)===front){
      let x=r*C(angle),y=v*S(angle);
      satellite(g,x,y,[8.9,5.8,3.1][j]*(1+.12*S(angle)),.25+.88*P(C(t*3+j),10),j===1)
     }
     if(j===0&&front)star(g,-r*.87,v*.493,1+8*P(S(t+.6),10),.26);
     g.restore()
   }
   ring(1,false);ring(0,false);ring(2,false);
   g.save();g.rotate(-.34+.18*C(t));
   const r0=71.8;
   orb(g,0,0,r0+.66,'#adbdff');
   g.drawImage(globe(u+.017*S(2*t)),-r0,-r0,2*r0,2*r0);
   g.save();g.beginPath();g.arc(0,0,r0,0,T);g.clip();
   let x=-r0*.86+S(t)*7;
   soft(g,x,-25,39,'#b1feff81');soft(g,46,52,69,'#c37bfc7c');g.restore();
   g.restore();
   ring(2,true);ring(0,true);ring(1,true);
   star(g,39,-68,2.8+6.7*P(M(0,C(2*t+.53)),14),.05);
   g.restore()
  }
 }

 const all=[vinyl,skyline,clover,planet];
 function init(g,k,n){
   let fn=all[k](n);
   return function(sec,rx=0,ry=0){
    g.setTransform(1,0,0,1,0,0);g.clearRect(0,0,n,n);g.save();g.setTransform(n/244,0,0,n/244,n/2,n/2);
    fn(g,frac(sec/8),rx*.54,ry*.54);g.restore()
   }
 }
 return {init}
})();
export const initArt = PassArt.init;
