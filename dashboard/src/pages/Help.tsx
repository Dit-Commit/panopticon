import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Card, HowFlow, PageHeader, type HowStep } from '../components/Card';
import { useTour } from '../components/Tour';
import { Icon } from '../sentinel/icons';

const workflow: HowStep[] = [
  {
    icon: 'people',
    title: 'Someone sends data to an AI',
    text: 'An employee types, pastes or uploads into ChatGPT, Claude, Gemini… The browser extension or the desktop agent on that laptop sees it first.',
    example: 'pastes “Pay GR16 0110 1250 0000 0001 2300 695”',
  },
  {
    icon: 'devices',
    title: 'Checked on the laptop',
    text: 'Card numbers, IBANs, Greek tax and social security numbers, API keys. Each is confirmed with its checksum, so a random number doesn’t count.',
    example: '1 IBAN found (check digits OK)',
  },
  {
    icon: 'policies',
    title: 'The policy acts on the spot',
    text: 'Log it, warn the employee, mask the data, or block the send, before anything leaves the computer.',
    example: 'Warn: “This message contains 1 IBAN”',
  },
  {
    icon: 'info',
    title: 'Only a masked record leaves',
    text: 'The server gets the kind of data, a masked snippet and a one-way hash. Never the text itself.',
    example: 'GR16 **** **** **** **** ***0 695',
  },
  {
    icon: 'inbox',
    title: 'Scored, and shown here',
    text: 'The server scores it from 0 to 100 by the data and the AI tool’s risk. High and critical ones become alerts for a person.',
    example: 'IBAN 35 + ChatGPT 30 = 65 → High → alert',
  },
];

const guides: { id: string; title: string; intro: string; steps: HowStep[] }[] = [
  {
    id: 'inbox',
    title: 'Inbox',
    intro: 'From an event to a decision by a person:',
    steps: [
      {
        icon: 'insights',
        title: 'Every event is scored',
        text: 'From 0 to 100: the most sensitive data in it (a card number weighs more than an email) plus how risky the AI tool is.',
        example: 'IBAN 35 + ChatGPT 30 = 65',
      },
      {
        icon: 'inbox',
        title: 'High or critical opens an alert',
        text: 'High is 50 to 74, critical 75 and up. Blocking doesn’t lower the score: a blocked attempt is still an attempt.',
        example: '65 → High → a new alert here',
      },
      {
        icon: 'people',
        title: 'A person decides',
        text: 'Open it, read the masked snippet, then mark it reviewed or dismiss it, with a note. Who did it and when is kept.',
        example: 'Reviewed by analyst · “trained, no leak”',
      },
    ],
  },
  {
    id: 'ai-tools',
    title: 'AI tools',
    intro: 'How risky each AI service is, and which ones the company approved:',
    steps: [
      {
        icon: 'tools',
        title: 'A catalog of AI services',
        text: 'Each tool has its web addresses, so sensors recognise it. A tool that isn’t in the catalog counts as high risk: that’s shadow AI.',
        example: 'ChatGPT = chatgpt.com, chat.openai.com',
      },
      {
        icon: 'info',
        title: 'Risk from data facts',
        text: 'Trains on your data +15, stores it outside the EEA +10, keeps prompts over 30 days +5; unknown counts as yes. 0 is low, 5 to 15 medium, 20 and up high.',
        example: '15 + 10 + 5 = 30 → high',
      },
      {
        icon: 'policies',
        title: 'Approve here, block in Policies',
        text: 'A sanctioned tool adds no risk to its events. Blocking a tool is a policy setting: the browser extension then shows a block page instead.',
        example: 'Microsoft Copilot: sanctioned → +0',
      },
    ],
  },
  {
    id: 'insights', // kept: old links point at #insights
    title: 'Analysis',
    intro: 'From one question to where to act first:',
    steps: [
      {
        icon: 'people',
        title: 'The question first',
        text: 'Use Department trends and Sensitive destinations to see which teams and AI tools recorded sensitive activity.',
        example: 'Finance: 12 · Sales: 4',
      },
      {
        icon: 'insights',
        title: 'Is it getting better?',
        text: 'Compare activity over time. Use the date and severity filters in Event logs to investigate changes.',
        example: 'critical 9 → 3 in a week',
      },
      {
        icon: 'activity',
        title: 'Where to act',
        text: 'Compare sensitive attempts by AI tool, department, data category and outcome. Open the matching events to investigate.',
        example: 'most blocked: credit cards → Gemini',
      },
    ],
  },
  {
    id: 'policies',
    title: 'Policies',
    intro: 'One place to decide; every sensor follows within seconds:',
    steps: [
      {
        icon: 'policies',
        title: 'One default, then overrides',
        text: 'Set what happens for everyone, then override it for a department or one person. The most specific setting wins; anything left unset is inherited.',
        example: 'Everyone: Warn · Finance: Block',
      },
      {
        icon: 'devices',
        title: 'Sensors pick it up in 30 s',
        text: 'Each sensor checks in every 30 seconds and downloads the policy when its version changed. No restart, nothing to install.',
        example: 'policy v12 → v13 on every sensor',
      },
      {
        icon: 'devices',
        title: 'Enforced on the device',
        text: 'Block stops the send, redact masks the data, warn asks the employee, log only records. It happens before anything leaves the laptop.',
        example: 'Block: “This message contains 1 card number”',
      },
    ],
  },
];

export default function Help() {
  const { hash } = useLocation();
  const tour = useTour();
  useEffect(() => {
    const section = document.getElementById(hash.slice(1));
    if (!section) return;
    section.scrollIntoView({ block: 'start' });
    section.focus({ preventScroll: true });
  }, [hash]);

  return (
    <>
      <PageHeader title="How Panopticon Sentinel works">
        Sensors check company data where it’s typed, before it reaches an AI tool.
      </PageHeader>
      <div className="space-y-4">
        <Card bodyClassName="p-4 sm:p-5" data-tour="how">
          <HowFlow steps={workflow} />
          <div className="mt-5 flex flex-wrap gap-2 border-t border-line pt-4">
            <Link to="/extension" className="s-button s-primary"><Icon name="extension" />Get the browser extension</Link>
            <button type="button" className="s-button" onClick={tour.start}><Icon name="help" />Take the 1-minute tour</button>
          </div>
        </Card>
        {guides.map(({ id, title, intro, steps }) => (
          <section id={id} key={id} tabIndex={-1}>
            <Card title={title}>
              <p className="mb-4 text-sm text-ink-2">{intro}</p>
              <HowFlow steps={steps} />
            </Card>
          </section>
        ))}
      </div>
    </>
  );
}
