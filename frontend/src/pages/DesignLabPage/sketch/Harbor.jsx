export default function Harbor() {
  return <svg viewBox="0 0 480 300" fill="currentColor" aria-hidden="true">
    <circle cx="277" cy="134" r="116" fill="var(--we-color-accent)" opacity=".22" />
    <path opacity=".13" d="M0 209q70-24 104-16l57-20 59 12 27-6 47 17 68-36 12 4 47-25 59 16v59H0Z" />
    <path opacity=".25" d="M65 217l82-14 64 6 35-8 43 4 83-18 33 5 75-17v46Z" />
    <path d="M202 225l36-10 16-14 28-3 8-93h17l9 101 14-2 18 13 44 8Z M285 98h27v7h-27z M286 85l12-10 13 10Z" />
    <path fill="none" stroke="currentColor" strokeWidth="2" d="M298 68v10m-9 7v15m18-15v15m-22 1v-7h27v7M103 223v-61l-20 53h20m-33 8h52l-8 6H80Z" />
    <path fill="var(--we-color-accent)" d="M292 87h12v10h-12zM296 128h4v10h-4zm0 40h4v10h-4z" />
    <path fill="none" stroke="currentColor" strokeWidth="1.6" d="M112 95q8-4 15 2 4-8 13-8m18-23q6-1 9 4 6-6 12-4m-5 51q7-4 13 1 5-7 10-6" />
    {[230,235,241,249,258,268,281].map((y,i) => <path key={y} opacity={0.55-i*.07} d={`M${i*24} ${y}h${169-i*15}l-36 1Zm202 0h${240-i*22}l-82 2Zm45 5h${94-i*12}l-36 1Z`} />)}
  </svg>;
}
