/** "Inside the bearing" from main's landing: the part list and the 3D bearing that pulls apart on scroll.
 *  three.js is lazy-loaded, so phones without WebGL only get the list. */
import { useScroll, useTransform } from "framer-motion";
import { lazy, Suspense, useRef, useState } from "react";
import { useT } from "../lib/i18n";
import { BEARING_PARTS, type BearingPart } from "../three/parts";
import { can3D } from "../three/support";

const BearingExplode = lazy(() => import("../three/BearingExplode"));

/** Piecewise-linear map as a plain function (framer's accelerated scroll path skipped ranges). */
function ramp(input: number[], output: number[]) {
  return (v: number) => {
    if (v <= input[0]) return output[0];
    for (let i = 1; i < input.length; i++) {
      if (v <= input[i]) return output[i - 1] + ((output[i] - output[i - 1]) * (v - input[i - 1])) / (input[i] - input[i - 1]);
    }
    return output[output.length - 1];
  };
}

export function BearingStory() {
  const { t } = useT();
  const use3D = can3D();
  const ref = useRef<HTMLElement>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start end", "center center"] });
  const explode = useTransform(scrollYProgress, ramp([0.3, 1], [0, 1]));
  const [hovered, setHovered] = useState<BearingPart | null>(null);
  return (
    <section className="section" ref={ref} aria-labelledby="bearing">
      <div className={use3D ? "bearing-split" : ""}>
        <div>
          <h2 id="bearing">{t("bearing.title")}</h2>
          <p className="muted bearing-lede">{t("bearing.lede")}</p>
          <ul className="part-list">
            {BEARING_PARTS.map((p) => (
              <li key={p.id} className={hovered === p.id ? "on" : ""}
                onMouseEnter={() => setHovered(p.id)} onMouseLeave={() => setHovered(null)}>
                <span className="part-name">{t(`bearing.${p.id}Name`)}</span>
                <span className="num part-freq">{t(`bearing.${p.id}Freq`)}</span>
                <span className="part-note muted">{t(`bearing.${p.id}Note`)}</span>
              </li>
            ))}
          </ul>
        </div>
        {use3D && (
          <Suspense fallback={<div className="bearing-canvas" />}>
            <BearingExplode explode={explode} hovered={hovered} onHover={setHovered} />
          </Suspense>
        )}
      </div>
    </section>
  );
}
