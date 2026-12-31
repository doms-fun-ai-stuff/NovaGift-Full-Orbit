varying vec3 local;
varying vec3 surfaceNormal;
varying vec3 eye;
uniform float time;

float glow(float x, float width) {
    float d = x / width;
    return exp(-d*d);
}

float hash(vec3 p) {
    p = fract(p*vec3(.1031,.1030,.0973));
    p += dot(p, p.yxz+33.33);
    return fract((p.x+p.y)*p.z);
}

// Three-dimensional mist moves through both faces of the sculpted oval.
float mist(vec3 p) {
    vec3 id = floor(p);
    vec3 f = fract(p);
    f = f*f*(3.-2.*f);
    float a = mix(hash(id),hash(id+vec3(1,0,0)),f.x);
    float b = mix(hash(id+vec3(0,1,0)),hash(id+vec3(1,1,0)),f.x);
    float c = mix(hash(id+vec3(0,0,1)),hash(id+vec3(1,0,1)),f.x);
    float d = mix(hash(id+vec3(0,1,1)),hash(id+vec3(1,1,1)),f.x);
    return mix(mix(a,b,f.y), mix(c,d,f.y),f.z);
}

void main() {
    vec3 n = normalize(surfaceNormal);
    vec3 view = normalize(eye);
    vec3 r = reflect(-view,n);
    vec2 p = local.xy;
    vec3 q = vec3(1.6*p.x,2.1*(p.y-.41*p.x),2.*local.z) + vec3(-.07,-.05,.12)*time;
    float fog = .55*mist(q)+.28*mist(2.3*q)+.17*mist(6.*q);
    float radius = length(p/vec2(1.898,.921));
    float light = glow(r.y+.28*r.x-.32,.21);
    vec3 ice = vec3(.49,.73,1.);
    vec3 pearl = vec3(.97,.97,1.);
    vec3 color;
#ifdef COBALT
    float cloud = smoothstep(.33,.86,fog+.14*mist(q*14.));
    vec3 gas = mix(vec3(.12,.28,.65),vec3(.54,.47,.80),smoothstep(.45,.76,fog));
    float band = glow(p.y-.48*p.x+.27-.42*(fog-.5),.27);
    color = gas*(.34*cloud+.21*band)*(.6+.4*light);
    color += ice*(.06+.2*cloud)*pow(radius,5.);
    color += vec3(.36,.50,.90)*glow(radius-.92,.054)*(.15+.48*cloud);
#elif defined(LETTERING)
    // Fade the raised lettering in from the central dot, then let it breathe.
    float edge = 1.98*(time-1.35)-abs(p.x)-max(0.,p.y-.20);
    float reveal = smoothstep(-.26,.21,edge);
    color = mix(ice,pearl,smoothstep(.3,.9,n.z));
    color *= reveal*(.80+.20*fog+.16*glow(edge,.28));
#elif defined(CHANNEL)
    color = ice*.1;
#elif defined(SILVER)
    color = mix(ice,pearl,light)*(.41+.59*fog);
#else
    float facing = max(0.,dot(view,n));
    color = mix(ice,vec3(1.,.86,.74),light*.74);
    color *= (.12+.22*light+.32*facing)*(.3+fog);
#endif
    gl_FragColor = vec4(color,1.);
}
