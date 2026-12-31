uniform float time;
uniform float presence;
uniform sampler2D jewel;
uniform vec2 tile;
uniform float center;
uniform float exitProgress;
uniform vec2 viewport;
uniform vec2 glint;
uniform float glintPower;
varying vec2 screen;

float gaussian(float d) { return exp(-d*d); }

void main() {
    vec2 axis = vec2(viewport.x/viewport.y,1.);
    vec2 p = (screen-vec2(.5,center))*axis;
    float radius = length(p);
    float focus = smoothstep(.08,1.25,time);
    float burst = gaussian((time-1.41)/.205);
    float wave = smoothstep(1.16,1.84,time);
    float reach = wave*(.72+length(axis)*.57);
    float reveal = smoothstep(-.001,.21,reach-radius);
    float flash = gaussian((time-1.48)/.135);
    float width = .002+.004*focus+.052*burst;
    float core = gaussian(radius/width);
    float mist = gaussian(radius/(.028+.086*focus+.38*burst));
    vec3 seed = (vec3(.4,.55,1.)*mist*.40 + vec3(.86,.94,1.)*core*2.4);
    seed += vec3(.64,.76,1.)*gaussian(p.y/(.00084+.005*burst))
            *gaussian(p.x/(.052+.37*focus))*(.32+.51*focus);
    seed += vec3(.43,.63,1.)*gaussian(p.x/.00094)*gaussian(p.y/(.022+.08*focus))*.69;
    seed *= (.4+focus)*(1.-smoothstep(1.35,1.97,time));
    float bloom = gaussian(radius/(.02+wave*1.38))*flash;
    float edge = gaussian((radius-reach)/.14)*burst;
    vec3 light = seed+vec3(.83,.88,1.)*(.57*bloom+.27*edge);
    vec2 g = (screen-glint)*axis;
    float star = gaussian(g.x*66.)*gaussian(g.y*940.) + gaussian(g.y*51.)*gaussian(g.x*940.);
    star += 1.32*gaussian(length(g)*185.)+.33*gaussian(length(g)*21.);
    light += glintPower*vec3(.83,.93,1.)*star;
    float through = smoothstep(.25,1.,exitProgress);
    light += vec3(.55,.7,1.)*through*gaussian(radius/(.008+exitProgress));
    // Translucent light: even the brightest phase leaves the sky visible.
    // Sample a pyramid of the real silhouette for the halo around the lettering.
    vec2 st = p/tile+.5;
    float level = log2(float(textureSize(jewel,0).x)/1024.);
    vec4 oval = texture2D(jewel,st);
    vec3 penumbra = textureLod(jewel,st,level+3.4).rgb;
    vec3 soft = textureLod(jewel,st,level+5.25).rgb;
    vec3 halo = textureLod(jewel,st,level+6.4).rgb;
    vec3 glow = (.33*penumbra+.44*soft+.53*halo)*vec3(.68,.86,1.);
    float opacity = reveal*(1.-through);
    vec3 mark = presence*oval.rgb*.80+sqrt(presence)*glow;
    gl_FragColor = vec4(light*(1.-through) + mark*opacity,
                        1.-opacity*(1.-presence*oval.a*.16));
}
