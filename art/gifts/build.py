"""NovaGift original packaging. Blender 4.3, coordinates in glTF space (+Z front)."""
import os
import sys
from math import cos, sin, tau, pi, radians
from pathlib import Path
import bpy
from mathutils import Vector

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))
scene = bpy.context.scene
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = 25
scene.frame_start, scene.frame_end = 1, 40
bpy.context.preferences.filepaths.save_version = 0
font = bpy.data.fonts.load(os.environ.get(
    'NOVA_FONT', '/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf'))
font.pack()


def material(name, hex_value, gloss, metal=0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    rgb = tuple((int(hex_value[i:i+2], 16)/255)**2.2 for i in [0, 2, 4])
    bsdf = mat.node_tree.nodes.get('Principled BSDF')
    mat.diffuse_color = bsdf.inputs['Base Color'].default_value = (*rgb, 1)
    bsdf.inputs['Metallic'].default_value = metal
    bsdf.inputs['Roughness'].default_value = gloss
    return mat


def xyz(x, y, z):
    return Vector((x, -z, y))


def new(name, data=None, parent=None, pos=(0, 0, 0)):
    obj = bpy.data.objects.new(name, data)
    scene.collection.objects.link(obj)
    obj.parent = parent
    obj.location = xyz(*pos)
    obj.empty_display_size = .08
    return obj


def mesh(name, mat, pts, faces, parent=None, smooth=False):
    data = bpy.data.meshes.new(name)
    data.from_pydata([xyz(*p) for p in pts], [], faces)
    data.materials.append(mat)
    data.update()
    if smooth:
        for face in data.polygons:
            face.use_smooth = True
    return new(name, data, parent)


def sheet(name, mat, path, z, depth, parent=None, edge=0):
    n = len(path)
    if sum(x*v-y*u for (x,y),(u,v) in zip(path, path[1:]+path[:1])) < 0:
        path = path[::-1]
    faces = [list(reversed(range(n))), list(range(n, 2*n))]
    for i in range(n):
        k = (i+1) % n
        faces.append((i, k, k+n, i+n))
    obj = mesh(name, mat, [(x,y,d) for d in (z-depth,z) for x,y in path], faces, parent)
    if edge:
        bevel = obj.modifiers.new('Soft fold', 'BEVEL')
        bevel.width, bevel.segments = edge, 3
        bevel.harden_normals = True
        obj.modifiers.new('Weighted normals','WEIGHTED_NORMAL')
    # A shared paper grain runs through each layer, including the cut edge.
    uv = obj.data.uv_layers.new()
    for face in obj.data.polygons:
        for i in face.loop_indices:
            p = obj.data.vertices[obj.data.loops[i].vertex_index].co
            uv.data[i].uv = ((p.x-p.y)*1.5, (p.z-p.y)*1.5)
    return obj


def round_rect(w, h, r, x=0, y=0):
    return [(x+sx*(w/2-r)+r*cos((i+j/6)*pi/2), y+sy*(h/2-r)+r*sin((i+j/6)*pi/2))
            for i,(sx,sy) in enumerate(((1,1),(-1,1),(-1,-1),(1,-1))) for j in range(7)]


def stroke(name, mat, path, r, parent=None, closed=False):
    data = bpy.data.curves.new(name, 'CURVE')
    data.dimensions = '3D'
    data.bevel_depth = r
    data.bevel_resolution = 1 if r >= .01 else 0
    line = data.splines.new('POLY')
    line.points.add(len(path)-1)
    for point, p in zip(line.points, path):
        point.co = (*xyz(*p),1)
    line.use_cyclic_u = closed
    data.materials.append(mat)
    return new(name, data, parent)


def foil(path, z, radius=.009, parent=None, closed=False, mat=None):
    return stroke('Inlay', mat or gold, [(x,y,z) for x,y in path], radius, parent, closed)


def lettering(text, size, x, y, z, mat, parent=None, rear=False):
    data = bpy.data.curves.new(text, 'FONT')
    data.font = font
    data.body, data.size = text, size
    data.align_x, data.align_y = 'CENTER', 'CENTER'
    data.extrude, data.resolution_u = .0025, 3
    data.space_character = 1.08
    data.materials.append(mat)
    obj = new(text, data, parent, (x,y,z))
    obj.rotation_euler = (pi/2, 0, pi if rear else 0)
    return obj


def marquise(x, y, z, w, h, angle=0, parent=None):
    path = [(x+a*cos(angle)-b*sin(angle), y+a*sin(angle)+b*cos(angle))
            for a,b in [(0,h),(-w,0),(0,-h),(w,0)]]
    sheet('Lozenge', gold, path, z, .004, parent)


def sprigs(y, z, parent=None, span=.68):
    for d in (-1,1):
        def branch(t):
            return d*(span+t*.49), y+.072*t*t
        foil([branch(i/12) for i in range(13)], z, .007, parent)
        for j in range(5):
            t = .15+j*.167
            for side in [-1,1]:
                x,b = branch(t)
                marquise(x+d*.055,b+side*.026,z+.004,.024,.061,-d*(.96 if side>0 else 2.26),parent)


def animate(obj, steps):
    for frame, position, tilt, spin, scale in steps:
        obj.location = xyz(*position)
        obj.rotation_euler = (tilt, -spin, 0)
        obj.scale = (scale,)*3
        for attr in ['location','rotation_euler','scale']:
            obj.keyframe_insert(data_path=attr, frame=frame)


def signature():
    back = material('Cotton', 'ecd7b7', .84)
    paper = material('Vellum', 'fff0d2', .78)
    top = material('Laid ivory', 'fff5e1', .83)
    crease = material('Crease', 'a67248', .71)
    liner = material('Silk', '803041', .52, .08)
    note = material('Insert', '53142a', .58)
    ruby = material('Wax', '9e0517', .31, .045)
    garnet = material('Intaglio', '830b1a', .37)
    sheet('Stock', back, round_rect(4,2.5,.075), -.045,.045,edge=.016)
    sheet('Lining', liner, round_rect(3.95,2.44,.06),-.042,.005)
    for w,r in [(3.77,.012),(3.68,.0045)]:
        foil(round_rect(w,w-1.5,.055),-.092,r,closed=True)
    lettering('NovaGift',.46,0,-.14,-.098,gold,rear=True)
    for i in [-1,1]:
        foil([(i*.14,.29),(i*.66,.29)],-.094)
        marquise(.76*i,.29,-.101,.064,.033)
    marquise(0,.29,-.1,.08,.145)
    sprigs(-.49,-.097,span=.09)
    # Return folds close the side and bottom seams while leaving the insert free.
    for d in (-1,1):
        sheet('Gusset',back,round_rect(.058,2.39,.024,1.96*d),.041,.11,edge=.013)
        sheet('Ear',back,[(d*1.998,1.185),(d*1.998,-1.172),(d*1.932,-1.246),
              (d*.029,-1.246),(d*.029,-.13)],.049,.027,edge=.009)
    sheet('Bottom fold',back,round_rect(3.89,.055,.024,0,-1.215),.067,.128,edge=.01)
    pocket = [(-1.998,-1.165),(-1.935,-1.248),(1.935,-1.248),(1.998,-1.165),
              (.23,.034),(.12,.072),(-.12,.072),(-.23,.034)]
    sheet('Lower pocket',paper,pocket,.081,.028,edge=.012)
    for d in [-1,1]:
        foil([(d*1.95,1.03),(d*1.95,-1.07),(d*1.78,-1.17),(0,-1.17)],.052,.007)
        foil([(d*1.859,-1.11),(d*.13,.014)],.083,.008)
        foil([(d*1.76,-1.11),(d*.13,-.04)],.083,.004)
    foil([(-1.765,-1.147),(1.765,-1.147)],.084,.008)
    lettering('NovaGift',.306,0,-.907,.087,gold)
    sprigs(-.927,.089)
    # Relative to the spine. Static, animated and jewellery pivots stay separate.
    flap = new('Flap',pos=(0,1.24,-.052))
    stroke('Spine',paper,[(-1.951,-.043,.066),(1.951,-.043,.066)],.060,flap)
    path = [(-1.99,-.082),(-1.93,.002),(1.93,.002),(1.99,-.082),
            (.234,-1.412),(.116,-1.48),(0,-1.499),(-.116,-1.48),(-.234,-1.412)]
    sheet('Fold shadow', crease,path,.157,.016,flap,.006)
    sheet('Inner silk',liner,path,.141,.006,flap)
    sheet('Flap leaf',top,path,.194,.039,flap,.014)
    for d in [-1,1]:
        for i in range(2):
            foil([(d*(1.87-i*.073),-.101),(d*.18,-1.35+i*.059)],.195,.009-i*.004,flap)
        foil([(0,-.102),(1.87*d,-.102)],.195,.008,flap)
        foil([(0,-.095),(d*1.84,-.095),(d*.13,-1.39)],.133,.009,flap)
    wax = new('Seal', parent=flap, pos=(0,-1.325,.197))
    new('Bail',parent=wax,pos=(0,-.315,.11))
    # Uneven hand-poured edge, smooth raised rim and an inset die impression.
    profile = [(.001,.012,0),(.31,.001,.5),(.35,.006,.95),(.371,.027,1),
               (.37,.055,1),(.349,.08,.96),(.323,.081,.5),(.308,.076,.14),
               (.293,.1,0),(.273,.104,0),(.259,.091,0),(.253,.069,0),(.001,.069,0)]
    n = 96
    pts, faces = [],[]
    for j,(r,d,weight) in enumerate(profile):
        for i in range(n):
            a = tau*i/n
            radius = r + weight*(.016*sin(5*a)+.009*sin(9*a+.8)+.012*cos(3*a)+.006*cos(14*a))
            pts.append((radius*cos(a),radius*sin(a),d+.009*weight*sin(7*a)))
            if j:
                k,l=(j-1)*n+i,(j-1)*n+(i+1)%n
                faces.append((k,l,l+n,k+n))
    mesh('Cire',ruby,pts,faces,wax,True)
    for r,depth,width,m in [(.232,.07,.007,garnet),(.218,.073,.005,gold),(.285,.106,.004,ruby)]:
        foil([(r*cos(tau*i/64),r*sin(tau*i/64)) for i in range(64)],depth,width,wax,True,m)
    lettering('N',.344,.005,-.006,.074,garnet,wax)
    lettering('N',.344,0,.006,.081,gold,wax)
    marquise(0,.155,.078,.019,.033,parent=wax)
    card = new('Note')
    sheet('Gilt edge',gold,round_rect(3.66,2.18,.115),.006,.034,card,.012)
    sheet('Letterpress',note,round_rect(3.627,2.15,.095),.012,.008,card)
    sheet('Reverse',note,round_rect(3.627,2.15,.095),-.028,.006,card)
    foil(round_rect(3.44,1.978,.066),-.036,.012,card,True)
    marquise(0,.6,-.045,.075,.14,parent=card)
    foil(round_rect(3.44,1.978,.066),.016,.012,card,True)
    foil(round_rect(3.36,1.898,.05),.016,.0045,card,True)
    lettering('For you',.438,0,.36,.019,gold,card)
    for d in (-1,1):
        foil([(d*.138,.724),(d*.692,.724)],.018,.007,card)
    marquise(0,.724,.022,.051,.111,parent=card)
    sprigs(.032,.02,card,span=.14)
    animate(wax,[(1,(0,-1.325,.197),0,0,1),(7,(0,-1.28,.53),.16,.25,1),
                 (12,(0,-1.18,.61),.25,.48,.0001)])
    animate(flap,[(8,(0,1.24,-.052),0,0,1),(29,(0,1.24,-.052),-4.27,0,1)])
    animate(card,[(23,(0,0,0),0,0,1),(38,(0,1.166,0),0,0,1),(40,(0,1.14,0),0,0,1)])


def export(stem, folder):
    scene.frame_set(1)
    bpy.context.view_layer.update()
    # Keep separate lettering and editable profiles in the source. Batch by
    # rigid part and finish for the web, without an external geometry decoder.
    bpy.ops.wm.save_as_mainfile(filepath=str(HERE/f'{stem}.blend'), compress=True)
    batches = {}
    for obj in list(scene.objects):
        if obj.type == 'EMPTY':
            continue
        batches.setdefault((obj.parent,obj.data.materials[0]), []).append(obj)
    for (parent,mat),objects in batches.items():
        bpy.ops.object.select_all(action='DESELECT')
        for obj in objects:
            obj.select_set(True)
        bpy.context.view_layer.objects.active = objects[0]
        bpy.ops.object.convert(target='MESH')
        if len(objects)>1:
            bpy.ops.object.join()
        bpy.context.object.name = (parent.name if parent else 'Body') + '_' + mat.name
    folder.mkdir(exist_ok=True, parents=True)
    path = folder/f'{stem}.glb'
    bpy.ops.export_scene.gltf(filepath=str(path), export_format='GLB',export_yup=True,
         export_animation_mode='SCENE',export_frame_range=True, export_force_sampling=True,
         export_anim_slide_to_zero=True, export_cameras=False,export_lights=False)
    print(stem, path.stat().st_size, 'bytes')
    assert path.stat().st_size <= 2_000_000


gold = material('Champagne foil', 'e3ac51', .238, .92)
if 'editions' in sys.argv:
    exec((HERE/'editions.py').read_text())
elif 'heirloom' in sys.argv:
    exec((HERE/'heirloom.py').read_text())
else:
    signature()
    export('signature-v1', ROOT/'public/gifts')
