varying vec3 local;
varying vec3 surfaceNormal;
varying vec3 eye;

void main() {
    vec4 p = modelViewMatrix * vec4(position, 1.);
    local = position;
    eye = -p.xyz;
    surfaceNormal = normalMatrix * normal;
    gl_Position = projectionMatrix * p;
}
