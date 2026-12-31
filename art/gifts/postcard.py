"""Gilt postcard. Three layers of cut paper form a mountain lake at sunset."""
sky=material('Sky','ffefcf',.85)
far=material('Distant','d2a165',.79)
hills=material('Ridge','88284e',.78)
shore=material('Near','53112c',.73)
card=new('Note')
sheet('Gilded edge',gold,round_rect(4,2.5,.135),.021,.042,card,.011)
sheet('Print stock',sky,round_rect(3.973,2.473,.122),.03,.019,card,.008)
sheet('Correspondence',stock,round_rect(3.973,2.473,.122),-.015,.015,card,.007)
line(round_rect(3.848,2.348,.082),.032,.009,card,gold,True)

# Radiating line engraving around a chased disc. The scenery is cut relief.
x,y=.664,.314
sheet('Sun',bright,arc(x,y,.41,n=64)[:-1],.039,.01,card,.004)
for i in range(31):
    a=.076+i*.099
    r=.578 if i%2 else .666
    line([(x+d*cos(a),y+d*sin(a)) for d in (.463,r)],.035,.006,card)
line(arc(x,y,.442,n=48)[:-1],.036,.007,card,gold,True)
for u,v,s in [(-1.56,.57,.068),(-1.095,.84,.053),(-.45,.51,.086),(-.12,.79,.044),
              (1.54,.815,.067),(1.37,.541,.034),(-1.37,.73,.021)]:
    star(u,v,.032,s,card,gold)
# The silhouette closes along the bottom edge of the inset print.
def relief(name,mat,ridge,z):
    sheet(name,mat,ridge+[(1.827,-1.08),(-1.827,-1.08)],z,.008,card,.002)
    line(ridge,z+.001,.007,card,bright)
relief('Distant peaks',far,[(-1.827,.322),(-1.61,.152),(-1.34,.309),(-1.226,.218),
    (-.957,.471),(-.75,.272),(-.55,.17),(-.37,.275),(.084,.05),(.255,.126),
    (.39,.044),(.768,.326),(.92,.205),(1.04,.222),(1.43,.432),(1.827,.234)],.045)
for x,y,w,h in [(-.957,.471,.151,.144),(-.37,.275,.108,.061),
                  (.768,.326,.158,.115),(1.43,.432,.164,.075)]:
    sheet('Light on the summit',bright,[(x-w,y-h),(x,y),(x+w,y-h),
          (x+.25*w,y-.76*h),(x,y-.983*h),(x-.33*w,y-.62*h)],.049,.004,card)

relief('Foothills',hills,[(-1.827,.41),(-1.438,.185),(-1.226,.035),(-.853,.244),
    (-.36,-.084),(.059,-.257),(.394,-.116),(.588,-.155),(.977,.07),
    (1.22,-.025),(1.48,.13),(1.827,.22)],.052)
relief('Lake',shore,[(-1.827,-.19),(-1.57,-.276),(-1.194,-.169),
    (-.823,-.31),(-.477,-.363),(.05,-.38),(.797,-.355),
    (1.244,-.297),(1.827,-.04)],.059)
for i in range(7):
    v=-.408-.035*i
    a=.038+.15*abs(sin(i*1.71))
    c=.655+.064*cos(i*2.31)
    line([(c-a,v),(c+a,v)],.061,.006,card,bright)
for d in [-1,1]:
    for j in range(5):
        u=d*(1.682-j*.157)
        v=-.456
        h=.22+.49*(1-j/5)+.128*sin(j*5)
        pine=[(u,v+h)]
        for sign in (1,-1):
            b=[]
            for k in range(4):
                r=h*(.087+.027*k)
                b+=[(u+sign*r,v+h*(.61-.177*k)),(u+sign*r*.45,v+h*(.68-.177*k))]
            pine+=b if sign==1 else b[::-1]
        sheet('Fir',shore,pine,.062,.012,card)
        for k in range(3):
            r=h*(.087+.027*k)
            line([(u+d*r,v+h*(.61-.177*k)),(u,v+h*(.88-.186*k))],.064,.005,card,gold)
press('NovaGift',.345,-.801,.061,card,bright)
for d in (-1,1):
    line([(d*.75,-.801),(d*1.42,-.801)],.061,.007,card,bright)
    star(d*1.516,-.801,.063,.049,card)

# Flipping the card reveals the note side. Private text stays in accessible HTML.
sheet('Writing field',ink,round_rect(3.78,2.28,.092),-.029,.007,card,.003)
frame(1.788,1.044,-.037,card,bright,.009,.128)
stamp=round_rect(.423,.5,.029,-1.402,.624)
line(stamp,-.038,.01,card,bright,True)
star(-1.402,.624,-.038,.121,card)
for i in range(3):
    line([(-1.315+j*.029,.529+i*.068+.035*sin(.44*j)) for j in range(30)],-.039,.005,card,bright)
press('For you',.525,-.085,-.042,card,bright)
star(0,.487,-.039,.116,card)
for d in (-1,1):
    line([(d*.095,-.575),(d*.781,-.575)],-.039,.008,card)
star(0,-.575,-.038,.044,card)
for f,turn,tilt,z in [(1,0,0,0),(8,-.091,.059,.16),(21,1.47,-.086,.58),
                      (36,pi+.026,0,.068),(40,pi,0,0)]:
    card.rotation_euler=(tilt,0,turn)
    card.location=xyz(0,0,z)
    for channel in ('rotation_euler','location'):
        card.keyframe_insert(data_path=channel,frame=f)
export('card-v2',ROOT/'public/gifts')
