import React, { useState, useContext } from 'react';
import { api } from '../api';
import { ConfigContext } from '../App';
import { useData, Modal, Field, act, age, fmtDate, Empty, Badge, PageHead, Tip, Icon, localDay, maskDemo } from '../ui';

const COUNTIES = ['Baringo', 'Bomet', 'Bungoma', 'Busia', 'Elgeyo-Marakwet', 'Embu', 'Garissa', 'Homa Bay', 'Isiolo', 'Kajiado', 'Kakamega', 'Kericho', 'Kiambu', 'Kilifi', 'Kirinyaga',
  'Kisii', 'Kisumu', 'Kitui', 'Kwale', 'Laikipia', 'Lamu', 'Machakos', 'Makueni', 'Mandera', 'Marsabit', 'Meru', 'Migori', 'Mombasa', 'Murang\'a', 'Nairobi', 'Nakuru', 'Nandi',
  'Narok', 'Nyamira', 'Nyandarua', 'Nyeri', 'Samburu', 'Siaya', 'Taita-Taveta', 'Tana River', 'Tharaka-Nithi', 'Trans Nzoia', 'Turkana', 'Uasin Gishu', 'Vihiga', 'Wajir', 'West Pokot'];

export function PatientForm({ initial, onSaved, onCancel, startVisit }) {
  const [p, setP] = useState(initial || { sex: '', county: 'Nairobi' });
  // possible existing records while the name or phone is typed, so the morning rush does not create duplicates
  const [similar, setSimilar] = useState([]);
  React.useEffect(() => {
    if (initial?.id) return;
    const ph = (p.phone || '').replace(/\s/g, ''), nm = `${p.first_name || ''} ${p.last_name || ''}`.trim();
    const q = ph.length >= 6 ? ph : (p.first_name && (p.last_name || '').length >= 2 ? nm : '');
    if (!q) { setSimilar([]); return; }
    const t = setTimeout(() => api.get('/patients?q=' + encodeURIComponent(q)).then(l => setSimilar(l.slice(0, 4))).catch(() => {}), 300);
    return () => clearTimeout(t);
  }, [p.first_name, p.last_name, p.phone]);
  const [visit, setVisit] = useState(!!startVisit);
  const [complaint, setComplaint] = useState('');
  const [ageY, setAgeY] = useState('');
  const set = (k, v) => setP(x => ({ ...x, [k]: v }));
  const fromAge = v => { setAgeY(v); if (v !== '' && Number(v) >= 0) set('dob', localDay(Date.now() - Number(v) * 365.25 * 864e5)); };
  const save = async () => {
    const saved = initial?.id ? await act(() => api.put('/patients/' + initial.id, p), 'Patient updated') : await act(() => api.post('/patients', p), `Registered ${p.first_name} ${p.last_name}`);
    let v = null;
    if (visit && !initial?.id) v = await act(() => api.post('/visits', { patient_id: saved.id, complaint }));
    onSaved(saved, v);
  };
  return (
    <Modal title={initial?.id ? 'Edit patient' : 'Register patient'} onClose={onCancel} wide
      footer={<><button onClick={onCancel}>Cancel</button><button className="primary" disabled={!p.first_name || !p.last_name || !p.dob || !p.sex} onClick={save}>{initial?.id ? 'Save changes' : visit ? 'Register and add to queue' : 'Register'}</button></>}>
      {similar.length > 0 && <div className="alert warn small" style={{ marginBottom: 12 }}><b>Already registered?</b> {similar.length === 1 ? 'This looks like' : 'These look like'} an existing patient. Use the record instead of making a second one:
        <div className="stack" style={{ gap: 4, marginTop: 6 }}>{similar.map(x => <div key={x.id} className="row" style={{ gap: 8 }}><b>{x.first_name} {x.last_name}</b><span className="faint">{x.mrn} · {x.sex} · {age(x.dob)} · {maskDemo(x.phone) || 'no phone'}</span>
          <button type="button" className="sm right" onClick={async () => { let v = null; if (visit) v = await act(() => api.post('/visits', { patient_id: x.id, complaint })); onSaved(x, v); }}>{visit ? 'Use and add to queue' : 'Use this record'}</button></div>)}</div></div>}
      <div className="fields">
        <Field label="First name *"><input value={p.first_name || ''} onChange={e => set('first_name', e.target.value)} autoFocus /></Field>
        <Field label="Last name *"><input value={p.last_name || ''} onChange={e => set('last_name', e.target.value)} /></Field>
        <div className="f"><span id="pf-sex">Sex *</span><div className="seg" role="radiogroup" aria-labelledby="pf-sex" style={{ alignSelf: 'flex-start' }}>{[['F', 'Female'], ['M', 'Male']].map(([k, l]) => <button type="button" key={k} role="radio" aria-checked={p.sex === k} className={p.sex === k ? 'on' : ''} onClick={() => set('sex', k)}>{l}</button>)}</div></div>
        <Field label="Date of birth *"><input type="date" value={p.dob || ''} max={localDay()} onChange={e => { set('dob', e.target.value); setAgeY(''); }} /></Field>
        <Field label="…or age in years" hint="Estimates date of birth"><input type="number" min="0" max="120" value={ageY} onChange={e => fromAge(e.target.value)} placeholder="e.g. 34" /></Field>
        <Field label="Phone"><input value={p.phone || ''} onChange={e => set('phone', e.target.value)} placeholder="07XX XXX XXX" /></Field>
        <Field label="National ID / birth cert. no."><input value={p.national_id || ''} onChange={e => set('national_id', e.target.value)} /></Field>
        <Field label="SHA number"><input value={p.sha_number || ''} onChange={e => set('sha_number', e.target.value)} /></Field>
        <Field label="County"><select value={p.county || ''} onChange={e => set('county', e.target.value)}>{COUNTIES.map(c => <option key={c}>{c}</option>)}</select></Field>
        <Field label="Allergies" span={2}><input value={p.allergies || ''} onChange={e => set('allergies', e.target.value)} placeholder="e.g. Penicillin (leave blank if none)" /></Field>
        <Field label="Chronic conditions" span={2}><input value={p.chronic || ''} onChange={e => set('chronic', e.target.value)} placeholder="e.g. Hypertension" /></Field>
        <Field label="Next of kin (name, relationship, phone)" span={4}><input value={p.next_of_kin || ''} onChange={e => set('next_of_kin', e.target.value)} /></Field>
        <div style={{ gridColumn: '1 / -1' }} className="consent">
          <b className="small">Privacy notice and sharing</b>
          <p className="faint small" style={{ margin: '2px 0 6px' }}>Tell the patient: we keep their record to treat them, under the Data Protection Act 2019. With their agreement we share what is needed with SHA or their insurer for payment, with the national Shared Health Record, and with facilities we refer them to. Saying no does not affect their care here.</p>
          <div className="row" style={{ gap: 14, flexWrap: 'wrap' }}>
            <label className="check"><input type="radio" name="consent" checked={p.consent_share === true || p.consent_share === 1} onChange={() => set('consent_share', true)} />Patient agrees to sharing</label>
            <label className="check"><input type="radio" name="consent" checked={p.consent_share === false || p.consent_share === 0} onChange={() => set('consent_share', false)} />Patient does not agree</label>
            {p.consent_at && <span className="faint small">Recorded {new Date(p.consent_at).toLocaleDateString('en-KE')} by {p.consent_by}</span>}
          </div>
        </div>
      </div>
      {!initial?.id && <div className="stack mt">
        <label className="check"><input type="checkbox" checked={visit} onChange={e => setVisit(e.target.checked)} />Start a visit and add to the queue now</label>
        {visit && <Field label="Reason for visit"><input value={complaint} onChange={e => setComplaint(e.target.value)} onKeyDown={e => e.key === 'Enter' && p.first_name && p.last_name && p.dob && p.sex && save()} placeholder="e.g. Fever for 2 days" /></Field>}
      </div>}

    </Modal>
  );
}

export default function Patients() {
  const c = useContext(ConfigContext);
  const [q, setQ] = useState('');
  const [list, reload] = useData('/patients?q=' + encodeURIComponent(q), [q]);
  const [adding, setAdding] = useState(false);
  return (
    <div className="page">
      <PageHead icon="patients" title="Patients" sub={list ? `${list.length}${list.length === 300 ? '+' : ''} patients${q ? ` matching “${q}”` : ' on file'}` : ''}>
        <button className="primary" onClick={() => setAdding(true)}><Icon name="plus" size={15} />Register patient</button>
      </PageHead>
      <Tip id="patients">Always <b>search first</b> (name, phone, ID or MRN) before registering, so the same person does not get two files. Click a patient to see their health dashboard.</Tip>
      <div style={{ position: 'relative', maxWidth: 560, marginBottom: 14 }}>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search by name, phone, MRN, national ID or SHA number" style={{ paddingLeft: 36 }} />
        <span style={{ position: 'absolute', left: 11, top: 10, color: 'var(--ink-3)' }}><Icon name="search" size={16} /></span>
      </div>
      <div className="tablewrap">
        <table className="table">
          <thead><tr><th>Patient</th><th>MRN</th><th>Sex / age</th><th>Phone</th><th>SHA</th><th>Flags</th><th>Last visit</th></tr></thead>
          <tbody>
            {(list || []).map(p => <tr key={p.id} className="click" onClick={() => (window.location.hash = '#/patients/' + p.id)}>
              <td><div className="row" style={{ flexWrap: 'nowrap' }}><span className="avatar" style={{ width: 30, height: 30, fontSize: 11.5, background: p.sex === 'F' ? '#fce7f3' : '#e0f2fe', color: p.sex === 'F' ? '#9d174d' : '#075985' }}>{p.first_name[0]}{p.last_name[0]}</span><b>{p.first_name} {p.last_name}</b></div></td>
              <td className="muted">{p.mrn}</td><td>{p.sex === 'F' ? 'Female' : 'Male'} · {age(p.dob)}</td>
              <td>{maskDemo(p.phone)}</td><td className="small">{p.sha_number ? <Badge tone="good">{p.sha_number}</Badge> : <span className="faint">-</span>}</td>
              <td><div className="row">{p.allergies && <Badge tone="bad">Allergy</Badge>}{publicChronic(p.chronic) && <Badge tone="info">{publicChronic(p.chronic)}</Badge>}</div></td>
              <td className="small muted">{fmtDate(p.last_visit) || 'Never'}</td></tr>)}
          </tbody>
        </table>
        {list && !list.length && <Empty icon="patients">No patients match “{q}”. <a href="#" onClick={e => { e.preventDefault(); setAdding(true); }}>Register a new patient</a></Empty>}
      </div>
      {adding && <PatientForm startVisit={c.consultation !== false} onCancel={() => setAdding(false)} onSaved={(p, v) => { setAdding(false); reload(); window.location.hash = v ? '#/visit/' + v.id : '#/patients/' + p.id; }} />}
    </div>
  );
}

// The patient list is seen by reception and cashiers: keep confidential diagnoses (HIV and similar) to the clinical record only
const CONFIDENTIAL = /\b(hiv|aids|art|arv|pmtct|prep|pep|stis?|syphilis|hepatitis b|hbv)\b|mental|psychiatr|depress/i;
function publicChronic(c) { return (c || '').split(/[,;]/).map(x => x.trim()).filter(x => x && !CONFIDENTIAL.test(x)).join(', '); }
