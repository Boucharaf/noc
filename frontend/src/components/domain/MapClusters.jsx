import { useState } from "react";
import { Marker, Tooltip, useMap, useMapEvents } from "react-leaflet";
import { divIcon, latLngBounds, point } from "leaflet";

import { num, pluralS } from "../../lib/format";

/**
 * Regroupement des points proches (AM-15).
 *
 * À l'échelle nationale, les sites d'une même ville se superposent : leurs
 * cercles se masquent et le pire état peut disparaître sous un voisin sain.
 * Les points à moins de RADIUS pixels les uns des autres sont donc réunis en
 * une pastille qui porte leur NOMBRE et la couleur du PIRE d'entre eux — un
 * groupe contenant une panne reste rouge. Un clic zoome sur le groupe ; au
 * zoom suivant il se défait de lui-même.
 *
 * Des points au MÊME endroit (les équipements d'un site partagent ses
 * coordonnées) ne se sépareraient à aucun zoom : ils sont disposés en
 * couronne autour de leur position, chacun cliquable.
 *
 * Calcul en pixels, refait à chaque fin de zoom : quelques centaines de
 * points, un parcours glouton suffit.
 */
const RADIUS = 34;
const SAME_PLACE_PX = 3;

function clusterPoints(map, points) {
  const zoom = map.getZoom();
  const clusters = [];
  for (const row of points) {
    const at = map.project([Number(row.latitude), Number(row.longitude)], zoom);
    const near = clusters.find((cluster) => cluster.center.distanceTo(at) <= RADIUS);
    if (near) {
      near.members.push({ row, at });
      const n = near.members.length;
      near.center = point(
        (near.center.x * (n - 1) + at.x) / n,
        (near.center.y * (n - 1) + at.y) / n,
      );
    } else {
      clusters.push({ center: at, members: [{ row, at }] });
    }
  }
  return { zoom, clusters };
}

function spread(map, zoom, cluster) {
  // Couronne : rayon qui grandit avec le nombre de points pour qu'ils ne se
  // touchent pas (≈ 18 px d'arc entre deux voisins).
  const n = cluster.members.length;
  const radius = Math.max(18, (18 * n) / (2 * Math.PI));
  return cluster.members.map(({ row }, index) => {
    const angle = (2 * Math.PI * index) / n - Math.PI / 2;
    const at = point(cluster.center.x + radius * Math.cos(angle), cluster.center.y + radius * Math.sin(angle));
    return { row, position: map.unproject(at, zoom) };
  });
}

function badge(count, color) {
  const size = count < 10 ? 26 : count < 100 ? 30 : 36;
  return divIcon({
    className: "",
    iconSize: [size, size],
    html:
      `<div style="width:${size}px;height:${size}px;border-radius:50%;background:${color};` +
      "border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.35);color:#fff;font:600 12px/1 inherit;" +
      `display:flex;align-items:center;justify-content:center">${count}</div>`,
  });
}

/**
 * `renderPoint(row, position)` dessine un point seul ; `colorOf(row)` et
 * `rankOf(row)` (plus petit = plus grave) colorent un groupe par son pire
 * membre ; `noun` nomme les éléments (« sites », « équipements »).
 */
export default function MapClusters({ points, renderPoint, colorOf, rankOf, noun }) {
  const map = useMap();
  // Un nouveau rendu à chaque fin de zoom : les distances en pixels changent.
  const [, setZoomTick] = useState(0);
  useMapEvents({ zoomend: () => setZoomTick((v) => v + 1), resize: () => setZoomTick((v) => v + 1) });
  const { zoom, clusters } = clusterPoints(map, points);

  return clusters.flatMap((cluster, index) => {
    if (cluster.members.length === 1) {
      const { row } = cluster.members[0];
      return [renderPoint(row, [Number(row.latitude), Number(row.longitude)])];
    }
    const samePlace = cluster.members.every(({ at }) => at.distanceTo(cluster.members[0].at) <= SAME_PLACE_PX);
    if (samePlace || zoom >= map.getMaxZoom()) {
      return spread(map, zoom, cluster).map(({ row, position }) => renderPoint(row, position));
    }
    const rows = cluster.members.map(({ row }) => row);
    const worst = rows.reduce((a, b) => (rankOf(b) < rankOf(a) ? b : a));
    const total = (field) => rows.reduce((sum, row) => sum + (Number(row[field]) || 0), 0);
    const bounds = latLngBounds(rows.map((row) => [Number(row.latitude), Number(row.longitude)]));
    const hasNodes = rows.some((row) => row.nodes != null);
    return [
      <Marker
        key={`cluster-${index}-${rows.length}-${rows[0].key}`}
        position={map.unproject(cluster.center, zoom)}
        icon={badge(rows.length, colorOf(worst))}
        eventHandlers={{
          click: () => map.fitBounds(bounds.pad(0.2), { padding: [24, 24], maxZoom: map.getMaxZoom() }),
        }}
      >
        <Tooltip direction="top" offset={[0, -12]}>
          <div style={{ fontSize: 12, lineHeight: 1.45 }}>
            <strong>
              {num(rows.length)} {noun} regroupés
            </strong>
            <br />
            Le plus touché : {worst.name}
            <br />
            {hasNodes && <>{num(total("nodes"))} équip. · </>}
            {num(total("alerts"))} alerte{pluralS(total("alerts"))}
            {hasNodes && <> · {num(total("incidents"))} incident{pluralS(total("incidents"))}</>}
            <br />
            <span style={{ opacity: 0.75 }}>clic pour zoomer</span>
          </div>
        </Tooltip>
      </Marker>,
    ];
  });
}
