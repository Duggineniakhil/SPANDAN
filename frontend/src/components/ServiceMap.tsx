/** Service area: the shop in the middle, rings every 10 km, example mills around Mysuru (bright = in the radius). */
import { MapPin } from "lucide-react";
import { useMemo } from "react";
import { EXAMPLE_MILLS, millsInRange, type Point } from "../lib/mechanicJoin";

const MAP_KM = 32; // ±32 km around the shop

export default function ServiceMap({ shopAt, radius }: { shopAt: Point; radius: number }) {
  const inRange = useMemo(() => millsInRange(shopAt, radius, EXAMPLE_MILLS), [shopAt, radius]);
  // km east/north of the shop → SVG units (0–200, shop in the middle)
  const toXY = (m: Point) => {
    const dy = (m.lat - shopAt.lat) * 111.32, dx = (m.lng - shopAt.lng) * 111.32 * Math.cos((shopAt.lat * Math.PI) / 180);
    return { x: 100 + (dx / MAP_KM) * 100, y: 100 - (dy / MAP_KM) * 100 };
  };
  const inside = new Set(inRange.map((m) => m.name));
  return (
    <section className="card join-map-card" aria-label="Service area">
      <div className="card-head"><h2><MapPin size={18} /> Your service area</h2><span className="kicker">{inRange.length} of {EXAMPLE_MILLS.length} mills</span></div>
      <svg viewBox="0 0 200 200" className="join-map" role="img"
        aria-label={`${radius} km around your shop reaches ${inRange.length} of the ${EXAMPLE_MILLS.length} example mills`}>
        {[10, 20, 30].map((km) => <circle key={km} cx="100" cy="100" r={(km / MAP_KM) * 100} className="join-ring" />)}
        <circle cx="100" cy="100" r={(radius / MAP_KM) * 100} className="join-radius" />
        {EXAMPLE_MILLS.map((m) => {
          const { x, y } = toXY(m);
          return <circle key={m.name} cx={x} cy={y} r="3.2" className={inside.has(m.name) ? "join-mill in" : "join-mill"}><title>{m.name}</title></circle>;
        })}
        <rect x="96" y="96" width="8" height="8" className="join-shop" />
      </svg>
      <p className="muted small">Square: your shop. Dots: example mills around Mysuru; the bright ones are inside your radius. Rings every 10 km.</p>
      {inRange.length > 0 && (
        <p className="small">Nearest: {inRange.slice(0, 3).map((m) => `${m.name} (${m.km.toFixed(1)} km)`).join(", ")}</p>
      )}
    </section>
  );
}
