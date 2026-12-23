#!/usr/bin/env python3
"""Writes scripts/demo/cascade-shop.sql: one separate, clearly named demo workspace.

Everything is invented. Phones are +1 555-000-xxxx and emails are @example.com, so nothing can reach a
person. Rows carry the seed's own markers (source=demo, smoke, [smoke-seed]), so Settings -> Clear demo
data removes them. Times are relative to the moment it runs, on the shop's clock.
Usage: python3 scripts/demo/build-cascade-shop.py '<name of a shop the demo owner already has>'
"""
import datetime, json, sys, uuid

NS = uuid.UUID("6f0f6a52-9d7e-4b43-9b57-0d3c5a0e2026")
uid = lambda *k: str(uuid.uuid5(NS, ":".join(map(str, k))))
SHOP, NAME, TZ = uid("shop"), "Cascade Auto Spa (Demo)", "America/Los_Angeles"
q = lambda v: "NULL" if v is None else str(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else str(v).lower() if isinstance(v, bool) else "'" + str(v).replace("'", "''") + "'"
j = lambda v: q(json.dumps(v, ensure_ascii=False)) + "::jsonb"
class Raw(str): pass
def lit(v): return str(v) if isinstance(v, Raw) else j(v) if isinstance(v, (dict, list)) else q(v)
# `day` days from today at a shop-local time
def at(day, hour, minute=0): return Raw(f"((v_today + interval '{day} days {hour} hours {minute} minutes') AT TIME ZONE '{TZ}')")
def ago(minutes): return Raw(f"(now() - interval '{minutes} minutes')")
arr = lambda ids: Raw("ARRAY[" + ",".join(q(i) for i in ids) + "]::uuid[]")
out = []
def ins(table, rows):
    cols = list(rows[0])
    assert all(list(r) == cols for r in rows), table
    out.append(f" INSERT INTO public.{table}({','.join(cols)}) VALUES\n" + ",\n".join("  (" + ",".join(lit(r[c]) for c in cols) + ")" for r in rows) + ";")

# ---------- menu ----------
MENU = {  # key: name, category, minutes, sedan, truck, addon, description
 "express": ("Express wash and wax", "maintenance", 90, 9500, 12500, "Hand wash, spray wax, tires and glass."),
 "interior": ("Full interior detail", "interior", 180, 22000, 27500, "Shampoo, steam, leather care and vents."),
 "full": ("Full detail", "maintenance", 300, 34000, 42000, "Inside and out, with clay and a one-step polish."),
 "correct": ("Paint correction", "correction", 480, 75000, 95000, "Two-step machine polish. Removes most swirls."),
 "ceramic2": ("Ceramic coating, 2 year", "protection", 420, 95000, 120000, "Single layer coating after a one-step polish."),
 "ceramic5": ("Ceramic coating, 5 year", "protection", 600, 165000, 195000, "Two layers with paint correction included."),
 "ppf": ("Front-end paint protection film", "protection", 720, 185000, 215000, "Bumper, partial hood, fenders and mirrors."),
 "tint": ("Ceramic window tint", "tint", 240, 42000, 52000, "Full vehicle, heat-rejecting ceramic film."),
 "maint": ("Coating maintenance wash", "maintenance", 90, 14500, 17500, "Keeps a coating working. Every six months."),
}
svc = lambda k: uid("svc", k)
price = lambda k, size: MENU[k][4 if size == "truck_suv" else 3]
ins("services", [dict(id=svc(k), shop_id=SHOP, name=m[0], description=f"{m[5]} [smoke-seed]", price_cents=m[3], duration_minutes=m[2], category=m[1], base_price_by_size={"sedan": m[3], "truck_suv": m[4]}) for k, m in MENU.items()])

# ---------- people: key, name, year, make, model, color, size, yes to offers (s/e/both/none), last visit days ago ----------
PEOPLE = [
 ("marcus","Marcus Bell",2023,"Tesla","Model Y","White","truck_suv","se",None),
 ("priya","Priya Shah",2024,"Porsche","Macan","Blue","truck_suv","se",None),
 ("jordan","Jordan Pike",2021,"Ford","F-150","Black","truck_suv","s",None),
 ("elena","Elena Ruiz",2022,"BMW","M340i","Gray","sedan","se",None),
 ("tom","Tom Hadley",2020,"Toyota","Tacoma","Silver","truck_suv","",None),
 ("grace","Grace Kim",2025,"Rivian","R1S","Green","truck_suv","se",None),
 ("devon","Devon Clarke",2019,"Honda","Accord","White","sedan","s",None),
 ("nina","Nina Petrov",2023,"Audi","Q5","Black","truck_suv","e",None),
 ("luis","Luis Ortega",2022,"Chevrolet","Corvette","Red","sedan","se",9),
 ("hannah","Hannah Moore",2021,"Subaru","Outback","Green","truck_suv","se",16),
 ("owen","Owen Brooks",2024,"Tesla","Model 3","Gray","sedan","se",4),
 ("tasha","Tasha Greene",2020,"Lexus","RX 350","White","truck_suv","s",23),
 ("ben","Ben Whitaker",2023,"GMC","Sierra","Black","truck_suv","se",31),
 ("sofia","Sofia Lindgren",2022,"Volvo","XC60","Blue","truck_suv","e",38),
 ("ray","Ray Delgado",2018,"Dodge","Charger","Orange","sedan","",45),
 ("amara","Amara Osei",2024,"Mercedes","GLC 300","Silver","truck_suv","se",52),
 ("kyle","Kyle Jensen",2021,"Jeep","Wrangler","Yellow","truck_suv","s",67),
 ("mei","Mei Tanaka",2023,"Lexus","IS 350","Red","sedan","se",74),
 ("walt","Walt Simmons",2019,"Ram","1500","Gray","truck_suv","s",82),
 # quiet for more than six months: the win-back list
 ("dana","Dana Webb",2022,"Tesla","Model 3","Blue","sedan","se",204),
 ("chris","Chris Navarro",2021,"Tesla","Model S","Black","sedan","se",221),
 ("ivy","Ivy Coleman",2023,"Tesla","Model Y","Red","truck_suv","se",238),
 ("paul","Paul Rasmussen",2020,"Ford","Mustang","Blue","sedan","se",255),
 ("lena","Lena Ortiz",2022,"Tesla","Model X","White","truck_suv","se",290),
 ("greg","Greg Foster",2017,"Acura","TLX","Gray","sedan","",310),
]
P = {}
for i, (k, name, yr, mk, md, col, size, yes, last) in enumerate(PEOPLE):
    P[k] = dict(id=uid("c", k), name=name, phone=f"+1555000{3100+i*7:04d}", email=name.lower().replace(" ", ".") + "@example.com", car=f"{yr} {mk} {md}", carlong=f"{yr} {mk} {md}, {col.lower()}", vid=uid("v", k), size=size, yes=yes, last=last, first=name.split()[0], veh=(yr, mk, md, col))

# ---------- jobs ----------
JOBS = []  # key, person, service, when, status, pay, created_minutes_ago, extra
def job(k, who, s, when, status, pay="unpaid", created=60*24*5, quote=None, lead=None, loc="shop", hold=None):
    JOBS.append(dict(id=uid("job", k), shop_id=SHOP, customer_id=P[who]["id"], lead_id=lead, quote_id=quote, vehicle_id=P[who]["vid"], scheduled_at=when, duration_minutes=MENU[s][2], service_name=MENU[s][0], service_ids=arr([svc(s)]), status=status, hold_reason=hold, location_type=loc, address={"line1": "2140 Example Loop", "city": "Salem"} if loc == "mobile" else None, payment_status=pay, quoted_amount_cents=price(s, P[who]["size"]), created_at=ago(created), internal_note=None))
D = 60*24
# The shop is closed on Sundays, so past work never lands on one.
open_day = lambda d: d + 1 if (datetime.date.today() - datetime.timedelta(days=d)).weekday() == 6 else d
hist = [("luis","ceramic5",9),("hannah","full",16),("owen","tint",4),("tasha","interior",23),("ben","ppf",31),("sofia","ceramic2",38),("ray","correct",45),("amara","ceramic5",52),("kyle","full",67),("mei","ppf",74),("walt","interior",82),
 ("dana","ceramic2",204),("chris","ceramic5",221),("ivy","ceramic2",238),("paul","correct",255),("lena","ppf",290),("greg","full",310),
 ("luis","full",98),("hannah","express",61),("owen","express",35),("tasha","express",88),("ben","full",120),("amara","maint",20),("mei","tint",40),("walt","express",27),("sofia","interior",92),("kyle","express",12),("ray","express",6)]
for n, (who, s, d) in enumerate(hist): job(f"h{n}", who, s, at(-open_day(d), 9 + n % 4), "paid" if n % 5 else "completed", "paid" if n % 5 else "unpaid", created=(d + 6) * D)
# yesterday's job nobody closed: Home asks whether it got done
job("late", "kyle", "interior", at(-1, 13), "in_progress", created=6*D)
L = lambda k: uid("lead", k); Q = lambda k: uid("quote", k)
job("t1", "elena", "ceramic2", at(0, 8), "in_progress", "deposit", 4*D, quote=Q("elena"), lead=L("elena"))
job("t2", "ben", "maint", at(0, 10), "checked_in", created=3*D)
job("t3", "hannah", "express", at(0, 14), "confirmed", created=2*D)
job("t4", "walt", "tint", at(0, 13), "booked", created=1*D, loc="mobile")
up = [("grace","ppf",1,8,"confirmed"),("owen","maint",1,13,"booked"),("tasha","full",6,9,"confirmed"),("luis","maint",3,10,"booked"),("mei","interior",5,9,"booked"),("devon","full",7,9,"confirmed"),("amara","express",8,11,"booked"),("sofia","maint",7,15,"booked"),("ray","ceramic2",12,8,"booked"),("nina","tint",13,9,"booked")]
for n, (who, s, d, h, st) in enumerate(up):
    linked = who in ("grace", "devon")
    job(f"u{n}", who, s, at(d, h), st, "deposit" if who == "grace" else "unpaid", (n % 6 + 1) * D, quote=Q(who) if linked else None, lead=L(who) if linked else None)
JOBOF = {(x["customer_id"], x["service_name"]): x["id"] for x in JOBS}

done = {}
for r, (who, s, d) in enumerate(hist): done.setdefault(who, []).append((d, price(s, P[who]["size"])))
ins("customers", [dict(id=p["id"], shop_id=SHOP, name=p["name"], phone=p["phone"], email=p["email"], source="demo", do_not_contact=False, vehicle_year=p["veh"][0], vehicle_make=p["veh"][1], vehicle_model=p["veh"][2], vehicle_color=p["veh"][3],
   lifecycle=Raw(q("lapsed" if p["last"] and p["last"] > 270 else "at_risk" if p["last"] and p["last"] > 180 else "active" if p["last"] else "lead") + "::public.customer_lifecycle"),
   lifetime_value_cents=sum(c for _, c in done.get(k, [])), jobs_count=len(done.get(k, [])),
   last_service_at=at(-min(d for d, _ in done[k]), 15) if k in done else None, last_visit_at=at(-min(d for d, _ in done[k]), 15) if k in done else None, last_transaction_at=at(-min(d for d, _ in done[k]), 15) if k in done else None,
   created_at=ago((p["last"] + 20) * D if p["last"] else 60 + n * 1500)) for n, (k, p) in enumerate(P.items())])
ins("vehicles", [dict(id=p["vid"], shop_id=SHOP, customer_id=p["id"], year=p["veh"][0], make=p["veh"][1], model=p["veh"][2], color=p["veh"][3], size_class=p["size"]) for p in P.values()])
ins("customer_channel_permissions", [dict(id=uid("perm", k, ch), shop_id=SHOP, customer_id=p["id"], channel=ch, destination=p["phone"] if ch == "sms" else p["email"], marketing_consent_at=ago(300 * D), consent_source="demo_seed") for k, p in P.items() for ch in ("sms", "email") if ch[0] in p["yes"]])

# ---------- leads and quotes ----------
LEADS = [ # person, stage, status, days ago, service, note, urgency
 ("marcus","new","new",0.05,"ceramic5","Wants the 5 year coating on a new Model Y. Asked about this weekend.","this week"),
 ("priya","new","new",0.2,"ppf","Facebook ad. New Macan, worried about rock chips on the highway.","this week"),
 ("tom","needs_quote","new",0.9,"full","Selling the truck. Wants it to look its best.",None),
 ("nina","needs_quote","new",1.6,"tint","Asked for ceramic tint on the whole car.",None),
 ("jordan","quote_sent","quoted",3,"ceramic2","Comparing two shops. Liked that we do paint correction.",None),
 ("dana","quote_sent","quoted",6,"ceramic5","Past customer. Coating is due and wants the longer one.",None),
 ("paul","follow_up","quoted",12,"correct","Went quiet after the quote. Show car.",None),
 ("chris","quote_sent","quoted",2,"ppf","Asked for film before a road trip.","this month"),
 ("elena","booked","booked",9,"ceramic2","Accepted online.",None),
 ("grace","booked","booked",7,"ppf","Paid the deposit.",None),
 ("devon","booked","booked",8,"full","Birthday present for his dad.",None),
 ("ivy","booked","booked",5,"ceramic2","Accepted the quote. Needs a day.",None),
 ("greg","lost","quoted",34,"ceramic5","Went with a cheaper wash instead.",None),
]
QUOTES = {"jordan":("viewed",2.8),"dana":("sent",5.6),"paul":("sent",11.5),"chris":("viewed",1.7),"elena":("booked",8.5),"grace":("booked",6.5),"devon":("booked",7.5),"ivy":("accepted",4.6),"greg":("declined",33)}
SVC_OF = {l[0]: l[4] for l in LEADS}
leads = [dict(id=L(k), shop_id=SHOP, customer_id=P[k]["id"], customer_name=P[k]["name"], phone=P[k]["phone"], car_info=P[k]["carlong"], vehicle_id=P[k]["vid"], pin_notes=note, status=st, stage=Raw(q(stage)+"::public.crm_stage"), source="demo", urgency=urg, est_value_cents=price(s, P[k]["size"]), service_interest_ids=arr([svc(s)]), lost_reason=Raw("'price'::public.crm_lost_reason") if stage == "lost" else None, created_at=ago(int(d*D)), stage_entered_at=ago(int(max(d-0.5, 0.02)*D))) for k, stage, st, d, s, note, urg in LEADS]
ins("leads", leads)
def line(s, size): return [{"service_id": svc(s), "name": MENU[s][0], "base_cents": price(s, size), "modifiers": [], "price_cents": price(s, size)}]
ins("quotes", [dict(id=Q(k), shop_id=SHOP, customer_id=P[k]["id"], vehicle_id=P[k]["vid"], lead_id=L(k), status=Raw(q(st)+"::public.quote_status"), line_items=line(SVC_OF[k], P[k]["size"]), subtotal_cents=price(SVC_OF[k], P[k]["size"]), discount_cents=0, total_cents=price(SVC_OF[k], P[k]["size"]), sent_via="email", sent_at=ago(int(d*D)), viewed_at=ago(int(d*D)-90) if st != "sent" else None, responded_at=ago(int((d-0.6)*D)) if st in ("booked","accepted","declined") else None, internal_note="[smoke-seed]", created_by="agent" if n % 2 else "owner", created_at=ago(int(d*D)+30)) for n, (k, (st, d)) in enumerate(QUOTES.items())])
out.append(" UPDATE public.leads l SET quote_id=q.id FROM public.quotes q WHERE q.lead_id=l.id AND l.shop_id=v_shop AND q.shop_id=v_shop;")
ins("appointments", JOBS)

# ---------- conversations ----------
MSG = []
def say(who, ch, *turns):
    for n, (mins, role, text) in enumerate(turns):
        MSG.append(dict(id=uid("m", who, ch, mins), shop_id=SHOP, customer_id=P[who]["id"], channel=ch, role=role, content=text, metadata={"smoke": True, "source": "demo", "direction": "inbound" if role == "customer" else "outbound"}, occurred_at=ago(mins), created_at=ago(mins)))
say("marcus","sms",(72,"customer","Hi, I just picked up a white Model Y. How much for a ceramic coating that lasts?"),(70,"gradia","Congrats on the new car, Marcus. Our 5 year coating for a Model Y is $1,950 and includes paint correction. Want me to hold a day for you?"),(41,"customer","That works. Any chance this weekend?"))
say("priya","facebook",(288,"customer","Saw your ad. I have a 2024 Macan and drive I-5 every day. Do you do paint protection film?"))
say("tom","email",(1300,"customer","Selling my Tacoma next week. What would it cost to make it look new again inside and out?"))
say("nina","web",(2300,"customer","Ceramic tint for a Q5, all windows. When could you fit me in?"))
say("jordan","email",(4320,"customer","Can you send me a price for the 2 year coating on my F-150?"),(4032,"gradia","Hi Jordan, your quote for the 2 year ceramic coating is ready: $1,200 for the F-150."),(3000,"customer","Thanks. Does that include fixing the swirls on the hood?"))
say("dana","email",(8640,"customer","My coating is about two years old. Is it time for a new one?"),(8064,"gradia","Hi Dana, it's due about now. Here's a quote for the 5 year coating on your Model 3: $1,650."))
say("chris","sms",(2880,"customer","Road trip in three weeks. Can you do film on the front of the Model S before then?"),(2448,"gradia","Yes. Front-end film for the Model S is $1,850 and takes a day and a half. I sent the quote over."))
say("elena","sms",(12960,"customer","How long does the 2 year coating take?"),(12950,"gradia","About a day, Elena. You drop off at 8 and pick up that evening."),(12240,"customer","Perfect, I accepted the quote."))
say("grace","voice",(10080,"customer","Called about film for a new Rivian. Drives gravel roads. Wants the whole front end covered before winter."))
say("ivy","email",(6624,"gradia","Hi Ivy, here's your quote for the 2 year coating on the Model Y: $1,200."),(5760,"customer","Accepted! What days do you have open?"))
say("hannah","sms",(1500,"customer","Can I add an interior wipe down tomorrow?"),(1490,"gradia","Of course, Hannah. It's included with your express wash."))
say("owen","sms",(5200,"customer","Tint looks incredible, thank you!"))
say("tasha","sms",(190,"customer","Could we move Tuesday to the afternoon? My flight changed."))
say("ray","voice",(9000,"customer","Called to ask about a coating for the Charger. Booked the 2 year for next week."))
ins("interactions", MSG)
ins("call_records", [dict(id=uid("call", n), shop_id=SHOP, customer_id=P[w]["id"], vapi_call_id=f"demo-call-{n}", summary=s, ended_reason="customer-ended-call", duration_seconds=sec, started_at=ago(m + 5), ended_at=ago(m), created_at=ago(m)) for n, (w, s, sec, m) in enumerate([
 ("marcus","Asked if we had anything open this weekend for a 5 year coating. Told him the owner would confirm a day.",142,35),("walt","Confirmed today's mobile tint and gave the gate code for his building.",88,95),("grace","Wants the whole front of a new Rivian covered before winter. Quote requested.",231,10080),("ray","Asked about a coating for a 2018 Charger and picked the 2 year.",187,9000),("nina","Wanted to know how long ceramic tint takes. About four hours.",96,2100)])])

# ---------- approvals ----------
ACT, WHY = [], []
def act(k, typ, payload, mins, because=None, status="pending", decided=None, result=None):
    ACT.append(dict(id=uid("act", k), shop_id=SHOP, action_type=typ, status=status, payload={"smoke": True, **payload}, requested_by=Raw("v_own"), created_at=ago(mins), decided_at=ago(decided) if decided else None, decided_by_user=Raw("v_own") if decided else None, result_id=result))
    if because: WHY.append(dict(shop_id=SHOP, pending_action_id=uid("act", k), source="demo", because=because, inputs={"rule": "demo_seed"}, created_at=ago(mins)))
who = lambda k: {"customer_name": P[k]["name"], "phone": P[k]["phone"], "customer_id": P[k]["id"], "source": "demo"}
act("q-tom","create_quote",{**who("tom"),"car_info":P["tom"]["carlong"],"services":["Full detail"],"notes":"Selling the truck next week.","lead_id":L("tom")},1200,"Tom asked by email what it costs to detail his Tacoma before selling it. The Full detail is on your menu for a truck.")
act("q-nina","create_quote",{**who("nina"),"car_info":P["nina"]["carlong"],"services":["Ceramic window tint"],"notes":"All windows.","lead_id":L("nina")},2050,"Nina filled in your website form asking for ceramic tint on every window of her Q5.")
act("q-priya","create_quote",{**who("priya"),"car_info":P["priya"]["carlong"],"services":["Front-end paint protection film"],"notes":"Drives I-5 every day.","lead_id":L("priya")},270,"Priya came from your Facebook ad asking about film. She drives the highway daily.")
tj = JOBOF[(P["tasha"]["id"], MENU["full"][0])]
ACT.append(None)
act("mv-tasha","reschedule_appointment",{**who("tasha"),"appointment_id":tj,"service":MENU["full"][0],"current_scheduled_at":"@@TJ@@","iso_new_start_time":"@@TJN@@","new_when":"the afternoon, same day","reason":"Flight changed"},180,"Tasha texted that her flight changed and asked for the afternoon of the same day.")
ACT.remove(None)
aj = JOBOF[(P["amara"]["id"], MENU["express"][0])]
act("cx-amara","cancel_appointment",{**who("amara"),"appointment_id":aj,"service":MENU["express"][0],"current_scheduled_at":"@@AJ@@","reason":"Out of town that week"},420,"Amara asked to cancel next week's express wash because she'll be out of town.")
act("r-jordan","send_email",{"to_email":P["jordan"]["email"],"customer_name":P["jordan"]["name"],"customer_id":P["jordan"]["id"],"lead_id":L("jordan"),"subject":"Your F-150 coating quote","body":"Hi Jordan,\n\nYes, the 2 year coating includes a one-step polish, which takes out light swirls. If the hood has deeper marks, we'd look at it first and tell you before doing any extra work.\n\nWant me to hold a day next week?\n\nCascade Auto Spa","category":"transactional","source":"demo","reason":"Asked whether the quote covers the swirls on his hood"},2900,"Jordan opened his quote and asked a question that hasn't been answered yet.")
camp = uid("campaign", "tesla")
for n, k in enumerate(("dana","chris","ivy","lena")):
    act(f"wb-{k}","send_email",{"to_email":P[k]["email"],"customer_name":P[k]["name"],"customer_id":P[k]["id"],"campaign_id":camp,"category":"marketing","subject":f"Time for a refresh on your {P[k]['veh'][2]}?","body":f"Hi {P[k]['first']},\n\nIt's been a while since we had your {P[k]['veh'][1]} {P[k]['veh'][2]} in. Winter roads are hard on paint, and we have a few openings after the holidays.\n\nWant us to save you a spot?\n\nCascade Auto Spa","source":"demo","reason":"Win-back: Tesla owners, 6 months or more since their last visit"},300+n,f"{P[k]['name']} drives a Tesla, hasn't visited in {P[k]['last']//30} months and said yes to offers.")
# decided earlier: what Activity shows
act("d-elena","create_quote",{**who("elena"),"car_info":P["elena"]["carlong"],"services":[MENU["ceramic2"][0]]},12400,"Elena asked by text how long the 2 year coating takes.",status="approved",decided=12300,result=Q("elena"))
act("d-grace","create_quote",{**who("grace"),"car_info":P["grace"]["carlong"],"services":[MENU["ppf"][0]]},10000,"Grace called about film for a new Rivian.",status="approved",decided=9500,result=Q("grace"))
act("d-chris","create_quote",{**who("chris"),"car_info":P["chris"]["carlong"],"services":[MENU["ppf"][0]]},2700,"Chris wants film done before a road trip.",status="approved",decided=2500,result=Q("chris"))
act("d-devon","book_appointment",{**who("devon"),"service":MENU["full"][0],"iso_start_time":"@@DJ@@"},9000,"Devon accepted his quote and picked a day.",status="approved",decided=8800,result=JOBOF[(P["devon"]["id"], MENU["full"][0])])
act("d-greg","create_quote",{**who("greg"),"car_info":P["greg"]["carlong"],"services":["Paint correction"]},47000,None,status="rejected",decided=46000)
ins("pending_actions", ACT)
ins("action_decisions", WHY)
# exact times for the booking changes, read from the jobs they point to
iso = "to_char({} AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"')"
out.append(f" UPDATE public.pending_actions p SET payload=p.payload||jsonb_build_object('current_scheduled_at',{iso.format('a.scheduled_at')}) FROM public.appointments a WHERE p.shop_id=v_shop AND a.id::text=p.payload->>'appointment_id';")
out.append(f" UPDATE public.pending_actions p SET payload=p.payload||jsonb_build_object('iso_new_start_time',{iso.format(f'(a.scheduled_at + interval {chr(39)}4 hours{chr(39)})')}) FROM public.appointments a WHERE p.id={q(uid('act','mv-tasha'))} AND a.id::text=p.payload->>'appointment_id';")
out.append(f" UPDATE public.pending_actions p SET payload=p.payload||jsonb_build_object('iso_start_time',{iso.format('a.scheduled_at')}) FROM public.appointments a WHERE p.id={q(uid('act','d-devon'))} AND a.id=p.result_id;")
# today's work belongs to someone
ids = ",".join(q(uid("job", k)) for k in ("t1", "t2", "t3", "u0", "u2"))
out.append(f" INSERT INTO public.shop_assignments(shop_id,member_id,appointment_id) SELECT v_shop,m.id,a.id FROM public.shop_memberships m, public.appointments a WHERE m.shop_id=v_shop AND m.user_id=v_own AND a.shop_id=v_shop AND a.id IN ({ids});")

hours = lambda o, c: {"open": o, "close": c}
settings = {"onboarding_done": True, "onboarding_step": 7, "business_kind": "detailing", "timezone_confirmed": {"zone": TZ, "at": datetime.datetime.now(datetime.timezone.utc).isoformat()}, "calendar": {"working_hours": {**{d: hours("08:00", "18:00") for d in ("mon","tue","wed","thu","fri")}, "sat": hours("09:00", "15:00"), "sun": None}}}
owner_shop = sys.argv[1]
sql = f"""-- Generated by scripts/demo/build-cascade-shop.py. A separate demo workspace: invented people only,
-- unreachable phones (+1 555-000-xxxx) and @example.com addresses. Touches no existing shop.
DO $seed$
DECLARE v_shop uuid:={q(SHOP)}; v_own uuid; v_today timestamp:=date_trunc('day',now() AT TIME ZONE '{TZ}');
BEGIN
 SELECT owner_id INTO STRICT v_own FROM public.shops WHERE name={q(owner_shop)};
 IF EXISTS(SELECT 1 FROM public.shops WHERE id=v_shop) THEN RAISE EXCEPTION 'The demo shop is already there. Nothing was changed.'; END IF;
 INSERT INTO public.shops(id,owner_id,name,location,timezone,plan,credit_limit,settings) VALUES(v_shop,v_own,{q(NAME)},'Salem, Oregon',{q(TZ)},'active',5000,{j(settings)});
""" + "\n".join(out) + "\nEND $seed$;\n"
open("scripts/demo/cascade-shop.sql", "w").write(sql)
print(len(sql), len(P), "people", len(JOBS), "jobs", len(ACT), "actions", SHOP)
