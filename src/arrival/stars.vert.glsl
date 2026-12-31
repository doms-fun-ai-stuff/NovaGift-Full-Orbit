uniform float time;
uniform float center;
uniform float exitProgress;
uniform vec2 pointer;
uniform vec2 viewport;
uniform vec4 frame;
uniform vec4 galaxyA;
uniform vec4 galaxyB;
uniform float pixelRatio;
uniform mat4 pose;
uniform float presence;

attribute vec3 seed;
varying vec3 tint;
varying float light;

void main() {
    vec2 origin = vec2(.5,center);
    float start = smoothstep(1.,1.76,time);
    float rush = 1.-smoothstep(1.35,2.7,time);
    float depth = position.z;
    float kind = seed.z;
    float rad = seed.x;
    vec2 point;
    vec2 scale = vec2(viewport.y/viewport.x,1.);
    if (kind>2.5) {
        float age = fract(position.y+time*(.11+seed.y*.05));
        float a = position.x + age*.19;
        float s = .946 + age*age*(1.+position.z) + .055*sin(8.*a+time*.55);
        vec3 pos = vec3(1.94*s*cos(a), 0.976*s*sin(a), .13+.45*position.z);
        pos.y += age*age*.71;
        gl_Position = pose*vec4(pos,1.);
        gl_PointSize = (1.5+3.55*rad)*pixelRatio;
        tint = mix(vec3(.32,.56,1.),vec3(1.,.97,.89),seed.y);
        light = (.17+.68*rad) * sin(3.14159*age) * (.36+.64*presence);
        light *= .71+.29*cos(5.*a+time*1.4);
        return;
    }
    if (kind<.5) {
        // A separate field of nearer stars, seen from a gently travelling camera.
        float z = 1.-.29*depth;
        vec2 cam = vec2(.035*sin(time*.26),.025*cos(time*.34)) + pointer*.029;
        point = origin + (position.xy + cam*depth*scale)/z;
        point = origin+(point-origin)*mix(.61, 1., start);
        light = .28+.41*rad;
    } else {
        // Orbit individual stars in two inclined discs. Each has a diffuse halo,
        // two spiral arms and a fast-moving central population.
        vec4 disk = kind < 1.5 ? galaxyA : galaxyB;
        float radius = position.x;
        float spin = (.127 / (.48+radius))*sign(disk.w);
        float angle = position.y + spin*(time+2.*start);
        float h = abs(disk.w);
        vec3 orbit = vec3(radius*cos(angle),radius*sin(angle),depth);
        vec2 plane = vec2(orbit.x, orbit.y*h+orbit.z*sqrt(1.-h*h));
        float s = sin(disk.z), c = cos(disk.z);
        vec2 relative = mat2(c,s,-s,c)*plane;
        point = (disk.xy-frame.zw)/frame.xy + .5 + relative*scale;
        light = (.19+.38*rad)*(.47+.53*smoothstep(0.,.34,radius));
        light *= 1.-smoothstep(.33,1.03,radius);
    }
    point += (point-origin)*exitProgress*(1.2+depth);
    tint = mix(vec3(.42,.64,1.),vec3(.98,.99,1.),seed.y);
    if (seed.y>.84) tint = vec3(1.,.8,.55);
    float phase = position.y*65. + depth*180.;
    light *= .75+.25*sin(time*(1.+seed.y*1.9)+phase);
    light += rush*.65*rad;
    float size = (kind<.5 ? 2.45 : 2.38) + rad*(kind<.5 ? 4.8 : 3.55);
    gl_PointSize = size*pixelRatio*(1.+.64*rush+exitProgress);
    gl_Position = vec4(2.*point-1.,.95,1.);
}
