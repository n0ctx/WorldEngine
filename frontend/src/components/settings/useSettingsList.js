import { useCallback, useEffect, useRef, useState } from 'react';
import { log } from '../../core/utils/logger.js';

// 切换模式时由设置页重建列表；同一模式下助手通知和手工保存也可能抢在初次加载前返回。
export function useSettingsList(event, read, initial) {
  const [data, setData] = useState(initial);
  const [loading, setLoading] = useState(true);
  const latest = useRef(null);

  const refresh = useCallback(async () => {
    const request = Symbol();
    latest.current = request;
    try {
      const next = await read();
      if (request === latest.current) setData(next);
    } catch (error) {
      if (request === latest.current) {
        log.error('settings.list_failed', error, { toast: error.message || '加载设置列表失败' });
      }
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, [read]);

  useEffect(() => {
    const onUpdated = () => { void refresh(); };
    window.addEventListener(event, onUpdated);
    onUpdated();
    return () => {
      latest.current = null;
      window.removeEventListener(event, onUpdated);
    };
  }, [event, refresh]);

  // 写入返回时原面板可能已卸载。通知当前面板和 AppRouter，后者只更新故事所在模式。
  function notifySaved() {
    window.dispatchEvent(new Event(event));
  }

  return { data, setData, loading, notifySaved };
}
