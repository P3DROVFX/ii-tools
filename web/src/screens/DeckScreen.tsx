import { useEffect, useMemo, useState } from 'preact/hooks';
import { t } from '../i18n';
import { linkHub } from '../link/hub';
import { activeStateSig, deckSig, focusSig, hasCap, isLockedSig, isOnlineSig } from '../link/topics';
import type { DeckItem } from '../link/types';
import { Card, Hint, StateShape } from '../ui/Design';
import { Icon } from '../ui/Icon';
import type { ShapeKind } from '../ui/shapes';

const DECK_SHAPES: ShapeKind[] = ['cookie9', 'cookie12', 'clover4', 'sunny', 'softBurst', 'flower'];
const BINDINGS_KEY = 'ii.deck.focusBindings.v1';

function readBindings(): Record<string, string> {
  try {
    const raw = localStorage.getItem(BINDINGS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeBindings(next: Record<string, string>): void {
  try {
    localStorage.setItem(BINDINGS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors.
  }
}

export default function DeckScreen({ onBack }: { onBack: () => void }) {
  const online = isOnlineSig.value;
  const locked = isLockedSig.value;
  const items = deckSig.value;
  const activeOn = activeStateSig.value;
  const focus = focusSig.value;
  const hasDeck = hasCap('deck');
  const hasFocus = hasCap('deckFocus');

  const [selectedGroup, setSelectedGroup] = useState<string>('__all__');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [bindings, setBindings] = useState<Record<string, string>>(() => readBindings());

  // Subscribe to PC window focus only while this screen is visible and deckFocus is offered.
  useEffect(() => {
    if (!online || locked || !hasDeck || !hasFocus) return;
    const syncSub = () => {
      const visible = typeof document === 'undefined' || document.visibilityState === 'visible';
      linkHub.subscribe('focus', visible);
    };
    const onHide = () => linkHub.subscribe('focus', false);
    syncSub();
    document.addEventListener('visibilitychange', syncSub);
    window.addEventListener('pagehide', onHide);
    return () => {
      document.removeEventListener('visibilitychange', syncSub);
      window.removeEventListener('pagehide', onHide);
      linkHub.subscribe('focus', false);
    };
  }, [online, locked, hasDeck, hasFocus]);

  const groups = useMemo(() => {
    const set = new Set<string>();
    for (const item of items) {
      if (item.group) set.add(item.group);
    }
    return Array.from(set);
  }, [items]);

  // Follow focused app class when bound to a page tab.
  const focusedClass = focus?.class?.trim() ?? '';
  useEffect(() => {
    if (!focusedClass) return;
    const bound = bindings[focusedClass.toLowerCase()];
    if (bound && (bound === '__all__' || groups.includes(bound))) {
      setSelectedGroup(bound);
    }
  }, [focusedClass, bindings, groups]);

  const visibleItems = useMemo(() => {
    if (selectedGroup === '__all__' || !groups.includes(selectedGroup)) return items;
    return items.filter((item) => item.group === selectedGroup);
  }, [items, selectedGroup, groups]);

  const runKey = async (item: DeckItem) => {
    if (!online || locked) return;
    try {
      await linkHub.runCmd('deck', item.id);
    } catch (err) {
      const code = typeof err === 'string' ? err : 'error';
      const label =
        code === 'locked'
          ? t('statusLocked')
          : code === 'unavailable'
            ? t('deckKeyUnavailable')
            : t('actionFailed');
      setErrors((prev) => ({ ...prev, [item.id]: label }));
      setTimeout(() => {
        setErrors((prev) => {
          const copy = { ...prev };
          delete copy[item.id];
          return copy;
        });
      }, 2000);
    }
  };

  const toggleBindFocusedApp = () => {
    if (!focusedClass || selectedGroup === '__all__') return;
    const key = focusedClass.toLowerCase();
    setBindings((prev) => {
      const next = { ...prev };
      if (next[key] === selectedGroup) {
        delete next[key];
      } else {
        next[key] = selectedGroup;
      }
      writeBindings(next);
      return next;
    });
  };

  const isBoundToCurrent =
    focusedClass !== '' &&
    selectedGroup !== '__all__' &&
    bindings[focusedClass.toLowerCase()] === selectedGroup;

  return (
    <main class="page-scroll">
      <div class="top-bar">
        <button type="button" class="icon-btn icon-btn-pane" aria-label={t('back')} onClick={onBack}>
          <Icon name="arrow_back" size={22} />
        </button>
        <div class="top-bar-title-wrap">
          <h1 class="type-xwide top-bar-title">{t('deckTitle')}</h1>
          {focusedClass && !locked && (
            <span class="type-live top-bar-sub">{t('deckFocused', { app: focusedClass })}</span>
          )}
        </div>
      </div>

      {!online ? (
        <Hint text={t('offlineBody')} />
      ) : locked ? (
        <Hint text={t('toolsLockedHint')} />
      ) : !hasDeck ? (
        <Hint text={t('deckDisabled')} />
      ) : items.length === 0 ? (
        <Hint text={t('deckEmpty')} />
      ) : (
        <>
          {groups.length > 1 && (
            <div class="tabs-scroll" role="tablist" aria-label={t('deckPages')}>
              <button
                type="button"
                role="tab"
                aria-selected={selectedGroup === '__all__'}
                class={`tab-pill ${selectedGroup === '__all__' ? 'is-active' : ''}`}
                onClick={() => setSelectedGroup('__all__')}
              >
                {t('deckAll')}
              </button>
              {groups.map((grp) => (
                <button
                  key={grp}
                  type="button"
                  role="tab"
                  aria-selected={selectedGroup === grp}
                  class={`tab-pill ${selectedGroup === grp ? 'is-active' : ''}`}
                  onClick={() => setSelectedGroup(grp)}
                >
                  {grp}
                </button>
              ))}
            </div>
          )}

          {hasFocus && focusedClass && selectedGroup !== '__all__' && (
            <div class="deck-focus-bar">
              <span class="type-live" style={{ fontSize: '13px', flex: 1 }}>
                {isBoundToCurrent
                  ? t('deckAutoBound', { app: focusedClass, group: selectedGroup })
                  : t('deckBindHint', { app: focusedClass })}
              </span>
              <button type="button" class="kbd-chip" onClick={toggleBindFocusedApp}>
                {isBoundToCurrent ? t('deckUnbind') : t('deckBind')}
              </button>
            </div>
          )}

          <div class="deck-grid" data-testid="deck-grid">
            {visibleItems.map((item, idx) => {
              const on = item.toggle && activeOn.includes(item.id);
              const errNote = errors[item.id];
              const tone = errNote ? 'error-container' : on ? 'primary-container' : 'pane';
              const shapeColor = errNote
                ? 'var(--m3-error)'
                : on
                  ? 'var(--m3-primary)'
                  : 'var(--m3-surface-container-highest)';
              const shapeFg = errNote
                ? 'var(--m3-on-error)'
                : on
                  ? 'var(--m3-on-primary)'
                  : 'var(--m3-on-surface)';
              return (
                <Card
                  key={item.id}
                  tone={tone}
                  radius="row"
                  onClick={() => void runKey(item)}
                  data-testid={`deck-key-${item.id}`}
                >
                  <div class="deck-key-body">
                    <StateShape
                      active={on}
                      size={48}
                      color={shapeColor}
                      fg={shapeFg}
                      on={DECK_SHAPES[idx % DECK_SHAPES.length]!}
                    >
                      <Icon name={item.icon || 'bolt'} size={24} />
                    </StateShape>
                    <span class="type-title deck-key-label">{errNote ?? item.name}</span>
                  </div>
                </Card>
              );
            })}
          </div>
        </>
      )}
    </main>
  );
}
