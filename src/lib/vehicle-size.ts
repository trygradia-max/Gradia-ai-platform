import type { VehicleSizeClass } from "@/lib/types/database"
import type { ParsedVehicle } from "@/lib/vehicle"

/**
 * The size of common vehicles, so a price that depends on size can be right without asking the owner. Only models
 * whose size nobody would argue about. Anything else returns null and a person decides: a wrong size is a wrong price.
 */
const MODELS: Partial<Record<VehicleSizeClass, string>> = {
  truck_suv:
    "model y,model x,cybertruck,f-150,f150,f-250,f250,f-350,f350,ranger,maverick,bronco,explorer,expedition,escape,edge,silverado,colorado,tahoe,suburban,traverse,equinox,trailblazer,sierra,canyon,yukon,acadia,terrain,ram 1500,ram 2500,ram 3500,1500,2500,3500,tacoma,tundra,4runner,highlander,rav4,sequoia,land cruiser,cr-v,crv,pilot,passport,ridgeline,hr-v,frontier,titan,pathfinder,rogue,armada,murano,wrangler,gladiator,grand cherokee,cherokee,compass,renegade,wagoneer,grand wagoneer,durango,palisade,santa fe,tucson,telluride,sorento,sportage,outback,forester,ascent,crosstrek,atlas,tiguan,cx-5,cx-50,cx-90,x3,x5,x7,q5,q7,q8,gx,lx,rx,escalade,navigator,aviator,range rover,defender,discovery,macan,cayenne,g-wagon,g63,gle,gls,glc,r1t,r1s,rdx,mdx,xc60,xc90",
  sedan:
    "model 3,model s,camry,corolla,avalon,prius,civic,accord,altima,sentra,maxima,elantra,sonata,k5,forte,malibu,impala,charger,jetta,passat,impreza,legacy,mazda3,3 series,5 series,7 series,330i,340i,530i,m3,m5,a3,a4,a6,a8,c300,e350,s500,is 350,es 350,tlx,ilx,g70,g80,stinger,panamera,taycan",
  coupe: "mustang,camaro,corvette,challenger,86,gr86,brz,supra,370z,350z,miata,mx-5,boxster,cayman,911,m2,m4,rc f,tt",
}
const SIZES = Object.entries(MODELS).flatMap(([size, names]) => names!.split(",").map((name) => [name, size as VehicleSizeClass] as const))

export function knownSize(vehicle: Pick<ParsedVehicle, "make" | "model">): VehicleSizeClass | null {
  const model = (vehicle.model ?? "").toLowerCase().trim()
  if (!vehicle.make || !model) return null
  // Longest first, so "grand cherokee" isn't read as "cherokee".
  const hit = SIZES.filter(([name]) => model === name || model.startsWith(`${name} `)).sort((a, b) => b[0].length - a[0].length)[0]
  return hit?.[1] ?? null
}
