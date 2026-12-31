"""Edition 2. Run via build.py -- editions [card]. Dimensions are glTF units."""
from math import sqrt

stock = material('Stock','ead4b5',.77)
fold = material('Fold','f2dec1',.74)
face = material('Face','fff1d6',.79)
edge = material('Pressed','b38147',.61,.17)
silk = material('Silk','7a1432',.52,.12)
ink = material('Insert','480f25',.53,.07)
gold = material('Gilt','e5ae56',.265,.88)
bright = material('Polished','ffda86',.23,.79)


def line(path,z,r=.008,part=None,mat=None,loop=False):
    foil(path,z,r,part,loop,mat or gold)


def arc(x,y,r,start=0,end=2*pi,n=32):
    return [(x+r*cos(start+(end-start)*i/n), y+r*sin(start+(end-start)*i/n))
            for i in range(n+1)]


def star(x,y,z,r,part=None,mat=None):
    # Raised facets meet at a ridge, like the die on a hot-foiling press.
    s=1 if z>=0 else -1
    ring=[(x+r*m*cos(i*pi/4),y+1.18*r*m*sin(i*pi/4),z)
          for i,m in enumerate([1,.32,1,.32]*2)]
    facets=[(i,(i+s)%8,8) for i in range(8)]
    mesh('Nova',mat or bright,ring+[(x,y,z+.009*s)],facets,part)


def press(text,size,y,z,part=None,mat=None):
    sign=1 if z>0 else -1
    # A low bevel catches the rim of the light even at a grazing angle.
    o=lettering(text,size,0,y,z+sign*.003,mat or gold,part,sign<0)
    o.data.extrude=.004
    o.data.bevel_depth=.0026
    o.data.bevel_resolution=0
    o.data.resolution_u=4
    if abs(z) > .05 and size>.3 and part is None:
        imprint=lettering(text,size,-.006*sign,y-.009,z,edge,part,sign<0)
        imprint.data.offset=.002


def frame(w,h,z,part=None,mat=None,r=.008,notch=.11):
    # Inverted quarter circles around each corner of the foil rule.
    path=[]
    for i,(x,y) in enumerate([(w,h),(-w,h),(-w,-h),(w,-h)]):
        path+=arc(x,y,notch,(i-1)*pi/2,(i-2)*pi/2,6)
    line(path,z,r,part,mat,True)


def crest(z,part=None):
    s=1 if z>0 else -1
    y=.215
    # The recessed die has a bevel and a small rosette milled around the rim.
    for i in range(2):
        path=[]
        for j in range(160):
            a=tau*j/160
            r=.479+.027*cos(16*a+pi*i)
            path.append((r*cos(a),y+r*sin(a)))
        line(path,z,.005,part,gold if i==0 else edge,True)
    for r,w,m in [(.436,.007,edge),(.414,.010,gold),(.309,.006,bright)]:
        line(arc(0,y,r,n=64)[:-1],z,w,part,m,True)
    for i in range(40):
        a=tau*i/40
        line([(r*cos(a),y+r*sin(a)) for r in (.337,.388 if i%2==0 else .37)],
             z,.006,part,bright)
    press('N',.59,y,z+s*.002,part)
    for side in [-1,1]:
        line([(side*.535,y),(side*1.12,y)],z,.007,part)
        star(1.2*side,y,z,.07,part)
    star(0,.84,z,.09,part)
    press('NovaGift',.39,-.517,z,part)
    for side in [-1,1]:
        line([(side*.1,-.84),(side*.51,-.84)],z,.007,part)
    star(0,-.84,z,.045,part)


def poured_seal(flap):
    wax=material('Carmine','af091e',.305,.045)
    shade=material('Die','730717',.39)
    seal=new('Seal',parent=flap)
    new('Bail',parent=seal,pos=(0,-.31,.085))
    # A convex, asymmetric pool surrounds a crisp recessed die.
    profile=[(.001,.001,0),(.305,-.003,.52),(.351,.002,1),(.373,.016,1),
             (.371,.033,1),(.347,.054,.95),(.323,.058,.73),(.303,.054,.24),
             (.284,.074,0),(.265,.077,0),(.252,.068,0),(.247,.044,0),
             (.214,.042,0),(.001,.042,0)]
    n=88
    pts,faces=[],[]
    for j,(r,d,w) in enumerate(profile):
        for i in range(n):
            a=tau*i/n
            rho=r+w*(.016*cos(5*a+.2)+.012*sin(8*a)+.011*cos(3*a)+.004*sin(17*a))
            pts.append((rho*cos(a),rho*sin(a),d+.008*w*sin(5*a+.7)))
            if j:
                k,l=(j-1)*n+i,(j-1)*n+(i+1)%n
                faces.append((k,l,l+n,k+n))
    mesh('Poured wax',wax,pts,faces,seal,True)
    for r,z,w,m in [(.253,.057,.008,shade),(.221,.046,.006,bright),(.195,.046,.006,shade)]:
        line(arc(0,0,r,n=52)[:-1],z,w,seal,m,True)
    press('N',.36,-.005,.052,seal,bright)
    star(0,.155,.05,.026,seal)
    star(0,-.161,.05,.021,seal)
    animate(seal,[(1,(0,-1.315,.113),0,0,1),(6,(0,-1.31,.32),.10,.1,1),
                  (9,(0,-1.29,.49),.24,.29,.91),(13,(0,-1.21,.55),.34,.51,.0001)])


def envelope():
    sheet('Foundation',stock,round_rect(4,2.5,.088),-.028,.031,edge=.012)
    sheet('Lining',silk,round_rect(3.948,2.435,.072),-.025,.006)
    # The address face is a blind-pressed double frame with a separate die.
    line(round_rect(3.87,2.37,.071),-.059,.009,None,edge,True)
    frame(1.869,1.115,-.061,r=.011,notch=.151)
    frame(1.814,1.061,-.060,mat=bright,r=.005,notch=.137)
    crest(-.062)
    for d in (-1,1):
        for q in (-1,1):
            x,y=1.63*d,.87*q
            star(x,y,-.061,.073)
            for path in [[(x-d*.084,y),(x-d*.22,y),(x-d*.29,y+q*.064),(x-d*.61,y+q*.064)],
                         [(x,y-q*.112),(x,y-q*.21),(x+d*.064,y-q*.28),(x+d*.064,y-q*.52)]]:
                line(path,-.061,.008)
        # Rolled returns are continuous through the cross section. Insets
        # leave room for the real insert in the channel between both sheets.
        sheet('Side return',stock,round_rect(.084,2.403,.04,d*1.957,0),.034,.086,edge=.021)
        sheet('Ear',fold,[(d*1.998,1.153),(d*1.998,-1.16),(d*1.91,-1.24),
              (d*.033,-1.237),(d*.033,-.197),(d*.15,-.11)],.036,.019,edge=.007)
        line([(d*1.896,1.003),(d*1.896,-1.013)],.036,.007,None,edge)
        line([(d*1.839,.933),(d*1.839,-.898)],.038,.006)
        for q in (-1,1):
            line([(d*1.776,.79*q),(d*1.776,.58*q),(d*1.72,.523*q),(d*1.72,.22*q)],.038,.007)
        star(1.72*d,0,.038,.078)
    sheet('Foot return',stock,round_rect(3.921,.088,.042,0,-1.205),.05,.10,edge=.024)
    pocket=[(-1.998,-1.133),(-1.979,-1.209),(-1.913,-1.249),(1.913,-1.249),
            (1.979,-1.209),(1.998,-1.133),(.31,-.005),(.18,.057),(0,.079),
            (-.18,.057),(-.31,-.005)]
    sheet('Pocket',face,pocket,.054,.019,edge=.007)
    line([(-1.818,-1.14),(1.818,-1.14)],.055,.009)
    for d in (-1,1):
        line([(d*1.818,-1.14),(d*.285,-.115)],.055,.009)
        line([(d*1.549,-1.076),(d*.37,-.289)],.055,.005,None,edge)
        line([(d*.737,-.881),(d*1.018,-.881)],.055,.007)
        star(d*1.088,-.881,.056,.043)
    press('NovaGift',.318,-.872,.056)
    flap=new('Flap')
    # Round spine around the top edge, joined directly to the scored flap.
    stroke('Round spine',face,[(-1.92,-.012,.055),(1.92,-.012,.055)],.055,flap)
    path=[(-1.998,-.034),(-1.976,.026),(-1.914,.043),(1.914,.043),
          (1.976,.026),(1.998,-.034)]
    for j in range(41):
        x=1.998-j*3.996/40
        path.append((x,-1.548+.765*sqrt(x*x+.025)-.053*x*x))
    # Recess the silk from the cut edge to avoid coincident bevels.
    inset=[(x*.974,y*.977-.012) for x,y in path]
    sheet('Flap lining',silk,inset,.093,.006,flap,.002)
    sheet('Flap',face,path,.111,.019,flap,.008)
    line([(-1.883,-.074),(1.883,-.074)],.112,.007,flap)
    for d in (-1,1):
        for a in range(2):
            x=1.878-.102*a
            line([(d*x,-.074),(d*x,-.215+a*.036),(d*1.75,-.303+.083*a),
                  (d*1.33,-.527+.083*a),(d*.22,-1.27+.081*a)],.112,.009-.004*a,flap)
        line([(d*1.79,-.18),(d*.24,-1.206)],.086,.007,flap)
        for i in range(3):
            x=.95+.132*i
            line([(d*x,-.188),(d*(x+.175),-.188),(d*(x+.32),-.264)],.112,.006,flap,edge)
    star(0,-.35,.111,.103,flap)
    for d in (-1,1):
        line([(d*.15,-.35),(d*.58,-.35)],.112,.007,flap)
        star(d*.644,-.35,.112,.034,flap)
    poured_seal(flap)
    note=new('Note')
    sheet('Gilt channel',gold,round_rect(3.65,2.17,.106),.011,.027,note,.01)
    sheet('Note face',ink,round_rect(3.61,2.13,.09),.013,.004,note)
    sheet('Note reverse',ink,round_rect(3.61,2.13,.09),-.016,.004,note)
    frame(1.698,.963,.014,note,bright,.007)
    frame(1.698,.963,-.020,note,bright,.007)
    press('For you',.487,.38,.015,note,bright)
    star(0,.767,.015,.077,note)
    star(0,.46,-.021,.22,note)
    for d in (-1,1):
        line([(d*.14,.767),(d*.605,.767)],.016,.008,note)
    animate(flap,[(9,(0,1.197,-.031),0,0,1),(30,(0,1.197,-.031),-4.17,0,1)])
    animate(note,[(23,(0,0,0),0,0,1),(38,(0,1.178,0),0,0,1),(40,(0,1.152,0),0,0,1)])


if 'card' in sys.argv:
    exec((HERE/'postcard.py').read_text())
else:
    envelope()
    export('wax-v2',ROOT/'public/gifts')
