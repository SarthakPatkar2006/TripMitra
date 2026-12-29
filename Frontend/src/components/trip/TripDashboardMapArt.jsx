export default function TripDashboardMapArt() {
  const contours = Array.from({ length: 19 }, (_, i) => {
    const points = Array.from({ length: 121 }, (_, j) => {
      const x = j * 5;
      const y = 8 + i * 12 + 17 * Math.sin(x / 66 + i * 0.16)
        + 9 * Math.sin(x / 29 - i * 0.13) + 12 * Math.cos(x / 110 + i * 0.2);
      return (j ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1);
    });
    return <path key={i} d={points.join(" ")} />;
  });
  return (
    <svg className="td-map-art" viewBox="0 0 600 250" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <pattern id="td-map-grid" width="32" height="32" patternUnits="userSpaceOnUse">
          <path d="M32 0H0V32" fill="none" stroke="#a3d8c7" strokeOpacity=".12" />
        </pattern>
        <linearGradient id="td-route-stroke" x1="0" x2="1">
          <stop stopColor="#a5e6c6" /><stop offset="1" stopColor="#f3c784" />
        </linearGradient>
      </defs>
      <rect width="600" height="250" fill="url(#td-map-grid)" />
      <g fill="none" stroke="#a4d9c7" strokeOpacity=".22" strokeWidth="1">{contours}</g>
      <path d="M96 190 C145 190 153 142 207 149 S277 171 310 116 S369 80 404 95 S469 56 513 47"
        fill="none" stroke="#092d2a" strokeWidth="8" strokeLinecap="round" />
      <path d="M96 190 C145 190 153 142 207 149 S277 171 310 116 S369 80 404 95 S469 56 513 47"
        fill="none" stroke="url(#td-route-stroke)" strokeWidth="3" strokeDasharray="5 7" strokeLinecap="round" />
      {[[96, 190], [207, 149], [310, 116], [404, 95], [513, 47]].map(([x, y], i) => (
        <g key={x}>
          <circle cx={x} cy={y} r={i === 4 ? 19 : 11} fill="#a7e6c6" opacity=".18" />
          <circle cx={x} cy={y} r={i === 4 ? 10 : 6} fill={i === 4 ? "#f2c486" : "#b3ebd2"} stroke="#123e38" strokeWidth="2" />
          {i === 4 && <circle cx={x} cy={y} r="3" fill="#24483e" />}
        </g>
      ))}
    </svg>
  );
}

