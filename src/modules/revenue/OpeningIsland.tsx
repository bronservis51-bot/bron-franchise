import { useId } from 'react';

export function OpeningIsland({built,chair,staff,ready,site}: {
  built:boolean; chair:boolean; staff:boolean; ready:boolean; site:boolean;
}) {
  const uid=useId();
  return <svg className="opening-island" viewBox="0 0 340 190" aria-hidden="true">
    <defs><linearGradient id={uid+"oFront"} x2="0.8" y2="1"><stop stopColor="#f9fcff"/><stop offset="1" stopColor="#bdcde8"/></linearGradient><linearGradient id={uid+"oBlue"}><stop stopColor="#1736c3"/><stop offset="1" stopColor="#547dff"/></linearGradient></defs>
    <g opacity={site ? 1 : .45}><path d="M25 121L153 74 317 115 189 177Z" fill="#8299cd" opacity=".22"/><path d="M31 113L154 68 312 110 190 169Z" fill={`url(#${uid}oFront)`} stroke="#b1c2e0"/><path d="M31 113L190 169 312 110v6L190 176 31 119Z" fill="#93a9d2"/>
    <g stroke="#98add3" opacity=".6"><path d="M70 127L193 78M110 141L234 89M151 155L274 100M62 102L221 154M93 91L252 139M123 80L282 124"/></g>
    </g>
    <g opacity={built ? 1 : .43}><path d="M113 100V24l115 22v66" fill="none" stroke="#394a72" strokeWidth="6"/><path d="M107 13l124 22v24L107 36Z" fill="#172647"/><path d="M107 13l9-4 124 22-9 4z" fill="#637592"/><path d="M231 35l9-4v24l-9 4z" fill="#364568"/><text x="0" y="0" transform="translate(118 30) skewY(10)" fontFamily="system-ui,sans-serif" fontSize="12" fontWeight="800" fill="#fff">БРОНЬ СЕРВИС</text></g>
    <g opacity={staff ? 1 : .33}><path d="M151 103V80q2-10 15-10t16 12v21" fill={`url(#${uid}oBlue)`}/><path d="M162 66v7q5 6 9 0v-8" fill="#d28d64"/><ellipse cx="166" cy="59" rx="10" ry="12" fill="#f3b88f"/><path d="M156 61q-6-16 10-16 14 0 10 18l-3-8-11-2-4 3z" fill="#242e48"/><path d="M154 81l-6 13 14 4M179 83l2 10-9 4" fill="none" stroke="#f3b88f" strokeLinecap="round" strokeWidth="6"/></g>
    <g opacity={built ? 1 : .43}><path d="M84 83l110 32v40L84 118Z" fill={`url(#${uid}oBlue)`}/><path d="M194 115l74-32v37l-74 35Z" fill="#203aab"/><path d="M79 80l112 32 81-31-30-8-51 20-83-22Z" fill={`url(#${uid}oFront)`} stroke="#91a7d0"/><path d="M79 80l112 32 81-31v6l-81 32L79 86Z" fill="#8295b6"/><path d="M90 95l96 28v23L90 115Z" fill="#e1edff"/><g fill="#283b67" transform="translate(101 101) skewY(17)"><rect width="10" height="13" rx="2"/><rect x="17" width="10" height="13" rx="2" fill="#7892eb"/><rect x="34" width="10" height="13" rx="2"/><rect x="51" width="10" height="13" rx="2" fill="#7892eb"/><rect x="68" width="10" height="13" rx="2"/></g><path d="M118 66l20 5-3 15-20-5z" fill="#1e2c47"/><path d="M119 68l17 4-2 11-17-4z" fill="#8facff"/></g>
    <g opacity={chair ? 1 : .33}><ellipse cx="91" cy="141" rx="25" ry="6" fill="#657eb0" opacity=".35"/><path d="M92 121v17m-14 3 14-4 14 5" stroke="#33466a" strokeWidth="4" fill="none"/><ellipse cx="92" cy="120" rx="19" ry="8" fill="#132755"/><path d="M72 120l-4-20q12-8 25 0l3 25q-17 5-24-5" fill="#2749bd"/><path d="M68 100q12-9 25 0" fill="none" stroke="#5d87ff" strokeWidth="4"/></g>
    {ready && <path className="island-stars" d="M65 36l3 10 10 3-10 3-3 10-3-10-10-3 10-3zM265 12l3 10 10 3-10 3-3 10-3-10-10-3 10-3zM289 53l2 6 6 2-6 2-2 6-2-6-6-2 6-2z" fill="#f5b530"/>}
  </svg>;
}
