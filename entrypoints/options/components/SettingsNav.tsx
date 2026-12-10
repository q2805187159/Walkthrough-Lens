import { Cpu, Mic, Shield, Sparkles } from 'lucide-react';

export type SettingsTab = 'models' | 'asr' | 'recording' | 'templates';

const tabs = [
  { id: 'models', label: '模型连接', Icon: Cpu },
  { id: 'asr', label: '转写设置', Icon: Mic },
  { id: 'recording', label: '隐私录制', Icon: Shield },
  { id: 'templates', label: '预设 Skill', Icon: Sparkles },
] as const;

export function SettingsNav({
  activeTab,
  onChange,
}: {
  activeTab: SettingsTab;
  onChange: (tab: SettingsTab) => void;
}) {
  return (
    <nav aria-label="设置分类" className="options-nav">
      {tabs.map(({ id, label, Icon }) => (
        <button
          key={id}
          type="button"
          aria-label={label}
          title={label}
          aria-current={activeTab === id ? 'page' : undefined}
          onClick={() => onChange(id)}
        >
          <Icon size={14} aria-hidden="true" />
          <span>{label}</span>
        </button>
      ))}
    </nav>
  );
}
