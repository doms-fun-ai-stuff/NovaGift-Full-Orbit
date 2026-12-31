varying vec3 tint;
varying float light;
void main() {
    vec2 p = gl_PointCoord-.5;
    float d = dot(p,p);
    float core = exp(-d*95.)+.145*exp(-d*14.);
    gl_FragColor = vec4(tint*core*light,1.);
}
