/** A consent notice: paragraphs are separated by an empty line; one starting with "# " is a heading. */
export default function ConsentText({ text }: { text: string }) {
  return <>{text.split('\n\n').map((p, i) => p.startsWith('# ')
    ? <h4 key={i} style={{ margin: '16px 0 4px' }}>{p.slice(2)}</h4>
    : <p key={i} className="careers-text" style={{ margin: '0 0 8px' }}>{p}</p>)}</>;
}
