uniform sampler2D field;
uniform vec4 frame;
uniform vec2 nova;
uniform vec2 viewport;
uniform float time;
uniform float center;
uniform float exitProgress;
varying vec2 screen;

float falloff(float x) {
    return exp(-x*x);
}

vec3 supernova(vec2 pos) {
    float r = length(pos);
    float pulse = .76+.15*sin(time*1.71)+.09*sin(time*2.6);
    vec3 cloud = vec3(.082,.11,.26)*falloff(r*10.)*pulse;
    cloud += vec3(.135,.23,.37)*falloff(r*31.)*pulse;
    float spikes = falloff(900.*pos.y)*falloff(8.*pos.x)
                 + .7*falloff(1000.*pos.x)*falloff(24.*pos.y);
    return cloud + vec3(1.,.85,.61)*(spikes*.33+falloff(r*158.)*.65)*pulse;
}

// A single meteor with an accelerating head and a cooling, tapering trail.
// Coordinates are aspect-correct, measured in picture heights.
vec3 meteor(vec2 uv) {
    float beat = (time-3.1)/5.2;
    if (beat<0. || fract(beat)>.255) return vec3(0.);
    float t = fract(beat)*4.;
    float cycle = mod(floor(beat),3.);
    vec2 start = cycle<1. ? vec2(.80,.98) : (cycle<2. ? vec2(.075,.81) : vec2(.98,.45));
    vec2 end = cycle<1. ? vec2(.26,.66) : (cycle<2. ? vec2(.71,.62) : vec2(.55,.075));
    vec2 axis = vec2(viewport.x/viewport.y, 1.);
    vec2 velocity = (end-start)*axis;
    vec2 dir = normalize(velocity);
    vec2 diff = (uv-start)*axis - velocity*t*(.78+.22*t);
    float trail = dot(diff,dir);
    float dist = abs(dot(diff,vec2(-dir.y,dir.x)));
    float fade = smoothstep(0.,.14,t)*(1.-smoothstep(.54,1.,t));
    float streak = falloff(trail/(.32*length(velocity)))*step(trail,0.);
    float line = .82*falloff(dist*1400.) + .18*falloff(dist*280.);
    vec3 tail = mix(vec3(.18,.43,1.),vec3(.83,.92,1.),streak*streak)*streak*line;
    float d = length(diff);
    return (tail + vec3(.35,.57,1.)*falloff(d*66.)*.72+vec3(1.5)*falloff(d*430.))*fade;
}

void main() {
    vec2 uv = (screen-.5)*frame.xy + frame.zw;
    vec2 scale = vec2(viewport.x/viewport.y,1.);
    vec2 v = (screen-vec2(.5,center))*scale;
    vec3 color = texture2D(field,uv).rgb;
    color *= .93 + .07*sin(time*.55+3.*screen.x+screen.y);
    color += supernova((uv-nova)/frame.xy*scale);
    float aura = .82+.12*sin(time*1.65)+exitProgress*2.;
    color += vec3(.044,.106,.29)*falloff(length(v)*3.35)*aura;
    color += vec3(.104,.094,.19)*falloff(length(v)*6.5)*aura;
    color += meteor(screen);
    gl_FragColor = vec4(color, 1.);
}
