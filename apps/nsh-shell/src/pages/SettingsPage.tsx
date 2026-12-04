// NSH 绑定待 M0 验证后接入。
// 本文件只渲染宿主提供的设置视图模型：不 import 任何 NSH 模块，
// 不做鉴权、不访问本地库、不执行任何设置副作用；点击只把动作上抛。

export interface SettingsDeviceView {
  readonly id: string;
  readonly name: string;
  readonly platformLabel: string;
  readonly capsLabel: string;
  readonly online: boolean;
}

export interface SettingsKeyValueView {
  readonly key: string;
  readonly value: string;
}

export interface SettingsActionView {
  readonly id: string;
  readonly label: string;
  readonly disabled?: boolean;
}

export interface SettingsChoiceItemView {
  readonly id: string;
  readonly label: string;
  readonly pressed?: boolean;
}

export type SettingsSectionView =
  | {
      readonly kind: "devices";
      readonly title: string;
      readonly note?: string;
      readonly devices: readonly SettingsDeviceView[];
    }
  | {
      readonly kind: "keyValues";
      readonly title: string;
      readonly note?: string;
      readonly rows: readonly SettingsKeyValueView[];
      readonly footnote?: string;
    }
  | {
      readonly kind: "actions";
      readonly title: string;
      readonly note?: string;
      readonly actions: readonly SettingsActionView[];
      readonly footnote?: string;
    }
  | {
      readonly kind: "choice";
      readonly title: string;
      readonly note?: string;
      readonly ariaLabel: string;
      readonly items: readonly SettingsChoiceItemView[];
      readonly currentLabel?: string;
      readonly footnote?: string;
    };

export interface SettingsPageProps {
  readonly title: string;
  readonly note?: string;
  readonly sections: readonly SettingsSectionView[];
  readonly onAction: (id: string) => void;
  readonly onChoice: (sectionTitle: string, id: string) => void;
}

function SettingsSection(props: {
  readonly section: SettingsSectionView;
  readonly onAction: (id: string) => void;
  readonly onChoice: (sectionTitle: string, id: string) => void;
}) {
  const { section } = props;
  if (section.kind === "devices") {
    return (
      <div className="rein-card">
        <div className="rein-card__head">
          <h2>{section.title}</h2>
          {section.note ? <span className="rein-muted rein-small">{section.note}</span> : null}
        </div>
        {section.devices.map((device) => (
          <div className="rein-device" key={device.id}>
            <span>
              <b>{device.name}</b> <span className="rein-muted rein-small">· {device.platformLabel}</span>
              <div className="rein-muted rein-small">{device.capsLabel}</div>
            </span>
            <span className="rein-pill" data-state={device.online ? "online" : "offline"}>
              <i />
              {device.online ? "在线" : "离线"}
            </span>
          </div>
        ))}
      </div>
    );
  }
  if (section.kind === "keyValues") {
    return (
      <div className="rein-card">
        <div className="rein-card__head">
          <h2>{section.title}</h2>
          {section.note ? <span className="rein-muted rein-small">{section.note}</span> : null}
        </div>
        <dl className="rein-kv">
          {section.rows.map((row) => (
            <div key={row.key} style={{ display: "contents" }}>
              <dt>{row.key}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
        {section.footnote ? (
          <p className="rein-muted rein-small" style={{ margin: "10px 0 0" }}>
            {section.footnote}
          </p>
        ) : null}
      </div>
    );
  }
  if (section.kind === "actions") {
    return (
      <div className="rein-card">
        <div className="rein-card__head">
          <h2>{section.title}</h2>
          {section.note ? <span className="rein-muted rein-small">{section.note}</span> : null}
        </div>
        <div className="rein-btnrow">
          {section.actions.map((action) => (
            <button
              key={action.id}
              type="button"
              className="rein-btn"
              disabled={action.disabled}
              onClick={() => props.onAction(action.id)}
            >
              {action.label}
            </button>
          ))}
        </div>
        {section.footnote ? (
          <p className="rein-muted rein-small" style={{ margin: "10px 0 0" }}>
            {section.footnote}
          </p>
        ) : null}
      </div>
    );
  }
  return (
    <div className="rein-card">
      <div className="rein-card__head">
        <h2>{section.title}</h2>
        {section.note ? <span className="rein-muted rein-small">{section.note}</span> : null}
      </div>
      <div className="rein-btnrow" style={{ alignItems: "center", gap: "12px" }}>
        <div className="rein-seg" role="group" aria-label={section.ariaLabel}>
          {section.items.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={item.pressed}
              onClick={() => props.onChoice(section.title, item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        {section.currentLabel ? <span className="rein-muted rein-small">{section.currentLabel}</span> : null}
      </div>
      {section.footnote ? (
        <p className="rein-muted rein-small" style={{ margin: "10px 0 0" }}>
          {section.footnote}
        </p>
      ) : null}
    </div>
  );
}

/** 设置页：账号与设备、同步状态、数据与安全、外观与窗口。 */
export function SettingsPage(props: SettingsPageProps) {
  return (
    <section className="rein-page" data-page="settings" data-active="true" aria-label="设置">
      <div className="rein-page-head">
        <h1>{props.title}</h1>
        {props.note ? <span className="rein-muted rein-small">{props.note}</span> : null}
      </div>
      {props.sections.map((section, index) => (
        <SettingsSection
          key={`${section.title}-${index}`}
          section={section}
          onAction={props.onAction}
          onChoice={props.onChoice}
        />
      ))}
    </section>
  );
}
