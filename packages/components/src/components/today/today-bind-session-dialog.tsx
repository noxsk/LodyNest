import * as stylex from '@stylexjs/stylex';
import { MessageSquare, Search } from 'lucide-react';
import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SessionId } from '@lody/shared';
import { Input } from '@lody/ui/input';
import { colors } from '@lody/ui/tokens/colors.stylex';
import { radius, space, text } from '@lody/ui/tokens/scales.stylex';
import {
  selectSessionMentionCandidates,
  useSessionMentionItems,
  type SessionMentionItem,
} from '@/components/mentions/mention-session-source';
import { isImeComposingNativeKeyboardEvent } from '@/lib/ime';
import { Dialog } from '@/ui/dialog';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/ui/drawer';
import { useFoldAwareSheetHeight } from '@/components/mobile/use-vertical-division';
import { TodayMobileContext } from './outline.stylex';

export type TodayBindSessionDialogProps = {
  open: boolean;
  mode: 'bind' | 'rebind';
  /** Current session id to exclude when rebinding a mention. */
  excludeSessionId?: string | null;
  onSelectSession: (sessionId: SessionId) => void;
  onOpenChange: (open: boolean) => void;
  /** Optional synthetic list for tests and Storybook; defaults to workspace sessions. */
  items?: readonly SessionMentionItem[];
};

const SESSION_LIMIT = 24;

const styles = stylex.create({
  body: {
    display: 'flex',
    flexDirection: 'column',
    gap: space[2],
    marginTop: space[2],
    minHeight: 0,
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    maxHeight: 300,
    overflowY: 'auto',
  },
  listMobile: {
    maxHeight: '50dvh',
  },
  item: {
    display: 'flex',
    alignItems: 'center',
    gap: space[2],
    width: '100%',
    textAlign: 'start',
    borderWidth: 0,
    backgroundColor: { default: 'transparent', ':hover': colors.hoverFill },
    color: colors.label,
    paddingBlock: space[1.5],
    paddingInline: space[2],
    borderRadius: radius.small,
    fontSize: text.subheadlineSize,
    cursor: 'pointer',
  },
  itemMobile: {
    minHeight: 44,
    paddingInline: space[3],
  },
  itemHighlighted: {
    backgroundColor: colors.hoverFill,
  },
  itemIcon: {
    width: 16,
    flexShrink: 0,
    display: 'inline-flex',
    justifyContent: 'center',
    color: colors.secondaryLabel,
  },
  itemText: {
    minWidth: 0,
    flex: 1,
    display: 'flex',
    alignItems: 'baseline',
    gap: space[2],
  },
  itemLabel: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  itemMeta: {
    flexShrink: 0,
    maxWidth: '40%',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: text.captionSize,
    color: colors.tertiaryLabel,
  },
  empty: {
    paddingBlock: space[4],
    paddingInline: space[2],
    fontSize: text.footnoteSize,
    color: colors.tertiaryLabel,
    textAlign: 'center',
  },
  mobileContent: {
    paddingInline: space[4],
    paddingBottom: `calc(${space[4]} + var(--safe-area-bottom, 0px))`,
  },
  mobileTitle: {
    fontSize: text.headlineSize,
    fontWeight: 600,
    color: colors.label,
    paddingTop: space[1],
  },
  srOnly: {
    position: 'absolute',
    width: 1,
    height: 1,
    padding: 0,
    margin: -1,
    overflow: 'hidden',
    clipPath: 'inset(50%)',
    whiteSpace: 'nowrap',
    borderWidth: 0,
  },
});

function sessionDisambiguator(item: SessionMentionItem, duplicateTitle: boolean): string | null {
  if (item.projectKey.startsWith('github:')) {
    return item.projectKey.slice('github:'.length);
  }
  if (!item.title || duplicateTitle) {
    return item.sessionId.slice(0, 8);
  }
  return null;
}

/**
 * Searchable conversation picker for binding a Today node to an existing
 * conversation or rebinding an existing / deleted mention. Subscribes to the
 * workspace session list only while open.
 */
export function TodayBindSessionDialog(props: TodayBindSessionDialogProps) {
  if (!props.open) return null;
  if (props.items) {
    return <TodayBindSessionDialogBody {...props} items={props.items} />;
  }
  return <TodayLiveBindSessionDialogBody {...props} />;
}

function TodayLiveBindSessionDialogBody(props: Omit<TodayBindSessionDialogProps, 'items'>) {
  const items = useSessionMentionItems();
  return <TodayBindSessionDialogBody {...props} items={items} />;
}

function TodayBindSessionDialogBody(
  props: Omit<TodayBindSessionDialogProps, 'items'> & { items: readonly SessionMentionItem[] }
) {
  const { t } = useTranslation();
  const mobile = useContext(TodayMobileContext);
  const maxHeight = useFoldAwareSheetHeight(75, false);
  const listboxId = useId();
  const optionRefs = useRef(new Map<string, HTMLButtonElement>());
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);

  const candidates = useMemo(() => {
    const filtered = props.excludeSessionId
      ? props.items.filter((item) => item.sessionId !== props.excludeSessionId)
      : props.items;
    const trimmed = query.trim();
    if (trimmed) return selectSessionMentionCandidates(filtered, trimmed, SESSION_LIMIT);
    return [...filtered].sort((a, b) => b.activityAt - a.activityAt).slice(0, SESSION_LIMIT);
  }, [props.excludeSessionId, props.items, query]);

  const titleCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of candidates) {
      const key = item.title.trim().toLowerCase();
      if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [candidates]);

  useEffect(() => {
    setIndex(0);
  }, [query, props.excludeSessionId]);

  const activeIndex = candidates.length > 0 ? Math.min(index, candidates.length - 1) : -1;
  const activeOption = activeIndex >= 0 ? candidates[activeIndex] : undefined;
  const optionDomId = (sessionId: string) => `${listboxId}-opt-${sessionId}`;

  useEffect(() => {
    if (!activeOption) return;
    optionRefs.current.get(activeOption.sessionId)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeOption]);

  const title =
    props.mode === 'rebind'
      ? t('today.rebindSessionTitle', 'Rebind conversation')
      : t('today.bindSessionTitle', 'Bind to conversation');

  const pick = (sessionId: SessionId) => {
    props.onSelectSession(sessionId);
    props.onOpenChange(false);
  };

  const handleDialogOpenChange = useCallback(
    (nextOpen: boolean, details?: { reason?: string; event?: Event }) => {
      if (!nextOpen) {
        const event = details?.event;
        if (
          event &&
          'key' in event &&
          isImeComposingNativeKeyboardEvent({
            key: (event as KeyboardEvent).key,
            isComposing: (event as KeyboardEvent).isComposing,
            keyCode: (event as KeyboardEvent).keyCode,
            which: (event as KeyboardEvent).which,
          })
        ) {
          return;
        }
      }
      props.onOpenChange(nextOpen);
    },
    [props.onOpenChange]
  );

  const body = (
    <div {...stylex.props(styles.body)}>
      <Input
        autoFocus
        size="medium"
        role="combobox"
        aria-expanded={true}
        aria-controls={listboxId}
        aria-autocomplete="list"
        aria-activedescendant={activeOption ? optionDomId(activeOption.sessionId) : undefined}
        leading={<Search size={14} />}
        placeholder={t('today.bindSessionSearch', 'Search conversations…')}
        value={query}
        data-testid="today-bind-session-search"
        onChange={(event) => setQuery(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (
            isImeComposingNativeKeyboardEvent({
              key: event.key,
              isComposing: event.nativeEvent.isComposing,
              keyCode: event.keyCode,
              which: event.which,
            })
          ) {
            return;
          }
          if (event.key === 'ArrowDown' && candidates.length > 0) {
            event.preventDefault();
            setIndex(
              (current) => (Math.min(current, candidates.length - 1) + 1) % candidates.length
            );
          } else if (event.key === 'ArrowUp' && candidates.length > 0) {
            event.preventDefault();
            setIndex(
              (current) =>
                (Math.min(current, candidates.length - 1) - 1 + candidates.length) %
                candidates.length
            );
          } else if (event.key === 'Enter' && activeOption) {
            event.preventDefault();
            pick(activeOption.sessionId);
          }
        }}
      />
      <div
        id={listboxId}
        role="listbox"
        aria-label={title}
        {...stylex.props(styles.list, mobile && styles.listMobile)}
      >
        {candidates.length === 0 ? (
          <span {...stylex.props(styles.empty)}>
            {t('today.noSessions', 'No matching sessions')}
          </span>
        ) : (
          candidates.map((item, itemIndex) => {
            const duplicateTitle = (titleCounts.get(item.title.trim().toLowerCase()) ?? 0) > 1;
            const meta = sessionDisambiguator(item, duplicateTitle);
            return (
              <button
                key={item.sessionId}
                ref={(el) => {
                  if (el) optionRefs.current.set(item.sessionId, el);
                  else optionRefs.current.delete(item.sessionId);
                }}
                id={optionDomId(item.sessionId)}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={itemIndex === activeIndex}
                data-today-bind-option={item.sessionId}
                {...stylex.props(
                  styles.item,
                  mobile && styles.itemMobile,
                  itemIndex === activeIndex && styles.itemHighlighted
                )}
                onMouseEnter={() => setIndex(itemIndex)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(item.sessionId)}
              >
                <span {...stylex.props(styles.itemIcon)}>
                  <MessageSquare size={14} strokeWidth={1.75} />
                </span>
                <span {...stylex.props(styles.itemText)}>
                  <span {...stylex.props(styles.itemLabel)}>
                    {item.title || t('today.untitledSession', 'Untitled session')}
                  </span>
                  {meta ? <span {...stylex.props(styles.itemMeta)}>{meta}</span> : null}
                </span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );

  if (mobile) {
    return (
      <Drawer open={props.open} onOpenChange={props.onOpenChange} repositionInputs={false}>
        <DrawerContent
          style={{ maxHeight }}
          xstyle={styles.mobileContent}
          data-testid="today-bind-session-dialog"
        >
          <DrawerTitle xstyle={styles.mobileTitle}>{title}</DrawerTitle>
          <DrawerDescription visuallyHidden>{title}</DrawerDescription>
          {body}
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <Dialog.Root open={props.open} onOpenChange={handleDialogOpenChange}>
      <Dialog.Content
        width={420}
        closeButton
        closeLabel={t('common.close', 'Close')}
        data-testid="today-bind-session-dialog"
      >
        <Dialog.Header>
          <Dialog.Title>{title}</Dialog.Title>
          <Dialog.Description {...stylex.props(styles.srOnly)}>
            {t('today.bindSessionSearch', 'Search conversations…')}
          </Dialog.Description>
        </Dialog.Header>
        {body}
      </Dialog.Content>
    </Dialog.Root>
  );
}
