// One skyline, seen first across the water and then through the archive window.
function Quay({ count, y, height, offset = 0 }) {
  const width = 1500 / count;
  return Array.from({ length: count }, (_, i) => {
    const h = height * (.4 + ((i * 37 + offset) % 23) / 30);
    return <g key={i} transform={`translate(${i * width - 40} ${y - h})`}>
      <path d={`M0 0l${width * .45} -${width * .43}L${width} 0v${h + 2}H0Z`} />
      <rect x={width * .72} y={-width * .48} width={width * .12} height={width * .55} />
      {Array.from({ length: 9 }, (_, j) => (j * 7 + i * 13) % 11 < 3 && <rect key={j} x={width * (.18 + j % 3 * .26)} y={h * (.12 + Math.floor(j / 3) * .28)} width={width * .065} height={h * .11} fill="#efb067" opacity={.3 + (i % 3) * .24} />)}
    </g>;
  });
}

function Window() {
  return <g fill="#0b1317">
    <path fillRule="evenodd" d="M0 0H1440V900H0ZM168 748H1272V265C1272-32 168-32 168 265Z" />
    <path d="M144 290H1300V305H144ZM330 80h24v680h-24zm760 0h24v680h-24zM140 710h1170v60H140Z" />
    <path fill="#794d35" d="M0 718h1440l-82 9H22ZM315 85h4v620h-4zm765 0h4v620h-4z" />
    <g transform="translate(285 475)">
      <circle fill="url(#we-sketch-lamp)" r="255" />
      <path d="M-7 16H7v190l66 18v10H-73v-10l66-18Z" />
      <path fill="#98603a" d="M-103 31Q-90-66-7-54V-72H7V-54Q90-66 103 31Z" />
      <ellipse cy="32" rx="101" ry="11" fill="#ffda91" />
    </g>
    {[0, 1, 2, 3].map(i => <g key={i} transform={`translate(${1070 + i % 2 * 23} ${672 - i * 38}) rotate(${i - 3})`}>
      <rect width="256" height="37" rx="4" fill="#30221f" />
      <path d="M12 4H240V31H12Z" fill="#936941" /><path stroke="#503728" strokeWidth="2" d="M17 13H238M20 22H239" />
    </g>)}
  </g>;
}

export default function Harbor({ inside }) {
  return <svg className="we-sketch-harbor" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <defs>
      <linearGradient id="we-sketch-sky" x2="0" y2="1"><stop stopColor="#102635" /><stop offset=".42" stopColor="#75969c" /><stop offset=".61" stopColor="#e3ba91" /><stop offset=".62" stopColor="#486368" /><stop offset="1" stopColor="#08171f" /></linearGradient>
      <radialGradient id="we-sketch-lamp"><stop stopColor="#ffda8e" /><stop offset=".22" stopColor="#ffb858" stopOpacity=".54" /><stop offset="1" stopColor="#ec8434" stopOpacity="0" /></radialGradient>
      <linearGradient id="we-sketch-beam"><stop stopColor="#fff3cb" stopOpacity="0" /><stop offset="1" stopColor="#fff3cb" stopOpacity=".55" /></linearGradient>
    </defs>
    <rect width="1440" height="900" fill="url(#we-sketch-sky)" />
    <path fill="#4c6670" opacity=".48" d="M0 235l134 57 48-12 238 108 191-64 172 64 197 16 119-50 99-6 242-106v241H0Z" />
    <g fill="#48616a" opacity=".7"><Quay count={62} y={480} height={76} /></g>
    <g fill="#263e48"><Quay count={36} y={540} height={95} offset={9} /></g>
    <path fill="url(#we-sketch-beam)" d="M117 175L948 226v13L117 350Z" />
    <g fill="#142832">
      <path d="M742 559l80-25 37-29 42-5 26-235h66l24 232 28 8 78 44 169 14ZM913 243h94v19h-94zM917 216l43-31 43 31Z" />
      <path stroke="#142832" fill="none" strokeWidth="5" d="M960 165v31m-35 18v35m70-35v35m-85 3v-20h100v20" />
      <path fill="#ccb595" opacity=".59" d="M928 265h21l-18 225h-28Z" />
      <path fill="#ffd28b" d="M931 218h58v25h-58zM952 313h10v21h-10zm0 65h10v21h-10z" />
      <circle cx="960" cy="230" r="120" fill="url(#we-sketch-lamp)" />
      <path d="M0 534H696L561 547H0ZM1440 524h-317l91 34h226Z" />
    </g>
    {Array.from({ length: 175 }, (_, i) => <path key={i} fill={i % 3 ? '#adc5c1' : '#ffc77e'} opacity={i % 3 ? .14 : .42} d={`M${i % 3 ? i * 193 % 1440 : 954 + Math.sin(i) * (i + 20) * .45} ${564 + i * 1.7}h${7 + i * 29 % 72}l-17 ${1 + i % 4}Z`} />)}
    <path fill="#0a1a22" d="M0 661l423 32 152 43 252 164H0ZM0 0h135l-27 900H0ZM167 0h31l-19 740h-26ZM1180 900l260-252v252Z" />
    <path fill="none" stroke="#0a1a22" strokeWidth="6" d="M0 24Q395 230 721 0M0 48Q390 331 841-10M0 494q286 331 506 114" />
    {inside && <Window />}
  </svg>;
}
