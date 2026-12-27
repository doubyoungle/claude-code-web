"use client";

import { Fragment, type ReactNode } from "react";
import { useTheme, type ThemePreference } from "@/hooks/useTheme";
import { THEME_OPTIONS } from "@/lib/theme";
import { useI18n } from "@/hooks/useI18n";
import { useEnterSendChoice, setEnterSendMode, type EnterSendChoice } from "@/hooks/useEnterSendMode";
import { useFontPreferences } from "@/hooks/useFontPreferences";
import { FONT_WEIGHT_OPTIONS, FONT_FAMILY_MAX_LENGTH } from "@/lib/font-preferences";
import { useTerminalTheme, setTerminalTheme } from "@/hooks/useTerminalTheme";
import { TERMINAL_THEME_DEFAULT, parseTerminalTheme } from "@/lib/terminal-theme";
import {
  useChatAppearance,
  CHAT_CONTENT_WIDTH_MIN,
  CHAT_CONTENT_WIDTH_MAX,
  CHAT_CONTENT_WIDTH_DEFAULT,
  CHAT_CONTENT_FONT_SIZE_MIN,
  CHAT_CONTENT_FONT_SIZE_MAX,
  CHAT_CONTENT_FONT_SIZE_DEFAULT,
} from "@/hooks/useChatAppearance";
import { useWebPreferences, webOptions, defaultWebPreferences, setWebPreferences } from "./web-preferences";
import styles from "./Settings.module.css";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={styles.section}>
      <div className={styles.sectionTitle}>
        <h3>{title}</h3>
      </div>
      <div className={styles.grid2}>{children}</div>
    </section>
  );
}

export function WebPreferencesPanel() {
  const prefs = useWebPreferences();
  const { t } = useI18n();
  const theme = useTheme();
  const chat = useChatAppearance();
  const fonts = useFontPreferences();
  const send = useEnterSendChoice();
  const terminal = useTerminalTheme();

  function select(key: keyof typeof webOptions, label: string, suffix: string, zero?: string) {
    return (
      <label className={styles.field}>
        {label}
        <select value={prefs[key]} onChange={(e) => setWebPreferences({ [key]: Number(e.target.value) })}>
          {webOptions[key].map((n) => (
            <option key={n} value={n}>
              {!n && zero ? zero : n + suffix}
            </option>
          ))}
        </select>
      </label>
    );
  }
  function toggle(key: "showErrors" | "showRunning" | "navigation" | "terminalCursorBlink", label: string) {
    return (
      <label className={styles.check}>
        <input
          type="checkbox"
          checked={prefs[key]}
          onChange={(e) => setWebPreferences({ [key]: e.target.checked })}
        />
        {label}
      </label>
    );
  }
  function reset() {
    if (!window.confirm("恢复此页的所有浏览器偏好？Claude Code 配置不会改变。")) return;
    setWebPreferences(defaultWebPreferences);
    fonts.resetFontPreference("ui");
    fonts.resetFontPreference("mono");
    setEnterSendMode("unset");
    setTerminalTheme(TERMINAL_THEME_DEFAULT);
    chat.setWidth(CHAT_CONTENT_WIDTH_DEFAULT);
    chat.setFontSize(CHAT_CONTENT_FONT_SIZE_DEFAULT);
    theme.setThemePreference("auto");
  }
  return (
    <div className={styles.body}>
      <div className={styles.form}>
        <Section title="外观与聊天">
          <label className={styles.field}>
            界面主题
            <select
              value={theme.preference}
              onChange={(e) => theme.setThemePreference(e.target.value as ThemePreference)}
            >
              {THEME_OPTIONS.map((o) => (
                <option key={o.id} value={o.id}>
                  {t(o.label)}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.field}>
            发送快捷键
            <select value={send} onChange={(e) => setEnterSendMode(e.target.value as EnterSendChoice)}>
              <option value="unset">跟随设备</option>
              <option value="enter">Enter</option>
              <option value="ctrlEnter">Ctrl / ⌘ + Enter</option>
            </select>
          </label>
          <label className={styles.field}>
            聊天宽度 · {chat.width} px
            <input
              type="range"
              min={CHAT_CONTENT_WIDTH_MIN}
              max={CHAT_CONTENT_WIDTH_MAX}
              step="10"
              value={chat.width}
              onChange={(e) => chat.setWidth(Number(e.target.value))}
            />
          </label>
          <label className={styles.field}>
            聊天字号 · {chat.fontSize} px
            <input
              type="range"
              min={CHAT_CONTENT_FONT_SIZE_MIN}
              max={CHAT_CONTENT_FONT_SIZE_MAX}
              value={chat.fontSize}
              onChange={(e) => chat.setFontSize(Number(e.target.value))}
            />
          </label>
          {(["ui", "mono"] as const).map((kind) => {
            const label = kind === "ui" ? "界面" : "等宽";
            return (
              <Fragment key={kind}>
                <label className={styles.field}>
                  {label}字体
                  <input
                    maxLength={FONT_FAMILY_MAX_LENGTH}
                    placeholder="本机字体名称，留空使用默认"
                    value={fonts[kind]}
                    onChange={(e) => fonts.setFontPreference(kind, e.target.value)}
                  />
                </label>
                <label className={styles.field}>
                  {label}字重
                  <select
                    value={fonts[`${kind}Weight`]}
                    onChange={(e) => fonts.setFontWeight(kind, Number(e.target.value))}
                  >
                    {FONT_WEIGHT_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.value} · {t(o.label)}
                      </option>
                    ))}
                  </select>
                </label>
              </Fragment>
            );
          })}
          {toggle("navigation", "显示对话导航与快速跳转")}
        </Section>
        <Section title="工具卡片">
          {select("groupThreshold", "连续调用自动折叠", " 次起", "不折叠")}
          {select("toolOutputLimit", "结果预览长度", " 字符", "显示全部")}
          {toggle("showErrors", "失败或被拒绝的调用始终单独显示")}
          {toggle("showRunning", "运行中的调用始终单独显示")}
        </Section>
        <Section title="搜索与任务">
          {select("searchLimit", "搜索结果上限", " 条")}
          {select("searchDelay", "停止输入后开始搜索", " 毫秒", "立即")}
          {select("recentTasks", "显示已结束任务", " 条", "仅显示运行中任务")}
        </Section>
        <Section title="内置终端">
          <label className={styles.field}>
            终端主题
            <select value={terminal} onChange={(e) => setTerminalTheme(parseTerminalTheme(e.target.value))}>
              <option value="dark">深色</option>
              <option value="light">浅色</option>
            </select>
          </label>
          {select("terminalFontSize", "终端字号", " px", "跟随聊天字号")}
          {select("terminalScrollback", "终端回滚缓冲区", " 行")}
          {toggle("terminalCursorBlink", "光标闪烁")}
        </Section>
        <div>
          <button className={styles.secondary} type="button" onClick={reset}>
            恢复 Web 默认偏好
          </button>
        </div>
      </div>
    </div>
  );
}
