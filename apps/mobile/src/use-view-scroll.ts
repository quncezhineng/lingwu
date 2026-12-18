import { useCallback, useRef } from "react";
import type { NativeScrollEvent, NativeSyntheticEvent, ScrollView } from "react-native";

/**
 * 页面内「列表 ↔ 详情」切换时保留阅读位置：
 * 进入详情回到顶部并记录离开时的位置，返回列表时恢复。
 */
export function useViewScroll() {
  const scrollRef = useRef<ScrollView>(null);
  const offsetRef = useRef(0);
  const stackRef = useRef<number[]>([]);
  const pendingRef = useRef<number | null>(null);

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    offsetRef.current = event.nativeEvent.contentOffset.y;
  }, []);

  const onViewModeChange = useCallback((mode: "detail" | "list") => {
    if (mode === "detail") {
      stackRef.current.push(offsetRef.current);
      pendingRef.current = null;
      scrollRef.current?.scrollTo({ y: 0, animated: false });
      return;
    }
    pendingRef.current = stackRef.current.pop() ?? 0;
    // 列表要等重新渲染、内容高度恢复后才能定位到离开时的偏移。
    requestAnimationFrame(() => {
      if (pendingRef.current == null) return;
      const y = pendingRef.current;
      pendingRef.current = null;
      scrollRef.current?.scrollTo({ y, animated: false });
    });
  }, []);

  const reset = useCallback(() => {
    stackRef.current = [];
    pendingRef.current = null;
  }, []);

  return { scrollRef, onScroll, onViewModeChange, reset };
}
