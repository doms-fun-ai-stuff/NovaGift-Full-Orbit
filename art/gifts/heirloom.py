"""Original petal-lattice étude, loaded only by build.py -- heirloom."""
from math import cos, sin, pi, tau


def keepsake():
    enamel = material('Malachite enamel', '006353', .19, .48)
    jade = material('Jade', '08b88d', .147, .36)
    velvet = material('Velvet', '072536', .98)
    pearl = material('Seed pearl', 'ffebb9', .21, .31)
    ink = material('Midnight', '073044', .5)
    lid = new('Lid', pos=(0,0,-1.22))
    card = new('Note')
    new('Bail',pos=(0,-.092,1.31))
    def circle(r,y,t,parent=None):
        return (r*sin(t),y,r*cos(t)+(1.22 if parent else 0))

    def ring(r,y,b,parent=None,mat=gold):
        stroke('Milled rim', mat,[circle(r,y,i*tau/72,parent) for i in range(72)],b,parent,True)

    def lathe(name, mat, profile, parent=None):
        n=72
        pts=[circle(r,y,i*tau/n,parent) for y,r in profile for i in range(n)]
        faces=[]
        for j in range(len(profile)-1):
            for i in range(n):
                a,b=j*n+i,j*n+(i+1)%n
                faces.append((a,b,b+n,a+n))
        mesh(name,mat,pts,faces,parent,True)

    def cabochon(x,y,z,w,h,d,mat,parent=None,turn=0,segments=12):
        pts,faces=[],[]
        for j in range(9):
            a=pi*(j/8-.5)
            for i in range(segments):
                t=tau*i/segments
                u,v=w*cos(a)*sin(t),d*cos(a)*cos(t)
                pts.append((x+u*cos(turn)+v*sin(turn),y+h*sin(a),z+v*cos(turn)-u*sin(turn)))
                if j:
                    k,l=(j-1)*segments+i,(j-1)*segments+(i+1)%segments
                    faces.append((k,l,l+segments,k+segments))
        mesh('Cabochon',mat,pts,faces,parent,True)

    lathe('Plinth',gold,[(-1.73,.01),(-1.73,.72),(-1.69,.778),(-1.62,.766),
          (-1.58,.62),(-1.47,.49),(-1.396,.513),(-1.33,.67),(-1.33,.01)])
    ring(.71,-1.61,.042,None,enamel)
    ring(.608,-1.372,.043)
    for upper in [False,True]:
        parent = lid if upper else None
        height = 1.73 if upper else -1.48
        def radius(a):
            return 1.226*cos(a)*(1-(.183 if upper else .018)*sin(a))
        shell=[(height*sin(a),radius(a)) for a in [pi*i/60 for i in range(31)]]
        lathe('Oval',enamel,shell if upper else shell[::-1],parent)
        lining=[(y*.905,max(.001,r-.096)) for y,r in shell]
        lathe('Lining',velvet,lining[::-1] if upper else lining,parent)
        for i in range(12):
            origin=i*tau/12
            for sign in [-1,1]:
                petals=[]
                for j in range(28):
                    a=.087+j*.044
                    t=origin+sign*.286*sin((a-.087)*5.29)
                    petals.append(circle(radius(a)+.014,height*sin(a),t,parent))
                stroke('Guilloche',gold,petals,.011,parent)
            for a in [.68]:
                x,y,z=circle(radius(a)+.016,height*sin(a),origin,parent)
                cabochon(x,y,z,.065,.092,.044,gold,parent,origin)
                x,y,z=circle(radius(a)+.05,height*sin(a),origin,parent)
                cabochon(x,y,z,.043,.063,.032,jade,parent,origin)
            x,y,z=circle(radius(.38)+.015,height*sin(.38),origin,parent)
            cabochon(x,y,z,.042,.042,.042,pearl,parent)
        ring(1.185,.025 if upper else -.032,.063,parent)
        ring(1.23,.106 if upper else -.109,.021,parent)
        ring(1.13,.019 if upper else -.019,.021,parent)
    # A narrow bezel follows the shell rather than crossing its silhouette.
    ring(radius(.594),1.73*sin(.594),.015,lid)
    ring(.278,1.65,.042,lid)
    cabochon(0,1.757,1.22,.197,.158,.197,gold,lid,segments=24)
    cabochon(0,1.862,1.22,.134,.135,.134,jade,lid,segments=24)
    cabochon(0,.011,1.245,.15,.164,.068,gold,segments=24)
    cabochon(0,.011,1.293,.113,.122,.053,jade,segments=24)
    sheet('Edge',gold,round_rect(1.395,.923,.07),.043,.085,card,.018)
    sheet('Insert',ink,round_rect(1.355,.88,.053),.054,.012,card)
    foil(round_rect(1.238,.753,.05),.056,.01,card,True)
    leaf=material('Illuminated foil', 'ffe199', .32, .63)
    light=leaf.node_tree.nodes.get('Principled BSDF')
    light.inputs['Emission Color'].default_value=(1,.59,.12,1)
    light.inputs['Emission Strength'].default_value=.44
    lettering('For you',.294,0,-.02,.059,leaf,card)
    marquise(0,.213,.065,.046,.094,parent=card)
    animate(lid,[(2,(0,0,-1.22),0,0,1),(25,(0,0,-1.22),-1.87,0,1)])
    animate(card,[(19,(0,-.51,.05),0,0,1),(38,(0,.69,.16),0,0,1),
                  (40,(0,.646,.16),0,0,1)])


keepsake()
export('heirloom-v1', ROOT/'public/gifts')
