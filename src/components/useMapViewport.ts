import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type WheelEvent,
} from 'react';

interface ViewportOptions {
  minZoom?: number;
  maxZoom?: number;
  zoomStep?: number;
  wheelStep?: number;
  viewBoxWidth?: number;
  viewBoxHeight?: number;
}

const DRAG_THRESHOLD_PX = 6;

export function useMapViewport({
  minZoom = 1,
  maxZoom = 4,
  zoomStep = 0.4,
  wheelStep = 0.25,
  viewBoxWidth = 800,
  viewBoxHeight = 600,
}: ViewportOptions = {}) {
  const [zoom, setZoom] = useState(minZoom);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [isWheelZooming, setIsWheelZooming] = useState(false);
  const wheelTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (wheelTimerRef.current !== null) {
        clearTimeout(wheelTimerRef.current);
      }
    };
  }, []);

  const dragRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  }>({
    active: false,
    startX: 0,
    startY: 0,
    originX: 0,
    originY: 0,
    moved: false,
  });
  const suppressNextClickRef = useRef(false);

  const clampZoom = (next: number) => Math.min(maxZoom, Math.max(minZoom, next));

  const handleZoomIn = () =>
    setZoom((z) => clampZoom(Number((z + zoomStep).toFixed(2))));

  const handleZoomOut = () => {
    setZoom((z) => {
      const next = clampZoom(Number((z - zoomStep).toFixed(2)));
      if (next <= minZoom) {
        setPan({ x: 0, y: 0 });
      }
      return next;
    });
  };

  const handleResetView = useCallback(() => {
    setZoom(minZoom);
    setPan({ x: 0, y: 0 });
  }, [minZoom]);

  const handleWheel = (event: WheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsWheelZooming(true);
    if (wheelTimerRef.current !== null) {
      clearTimeout(wheelTimerRef.current);
    }
    wheelTimerRef.current = setTimeout(() => {
      setIsWheelZooming(false);
      wheelTimerRef.current = null;
    }, 160);
    const delta = event.deltaY < 0 ? wheelStep : -wheelStep;
    setZoom((z) => {
      const next = clampZoom(Number((z + delta).toFixed(2)));
      if (next <= minZoom) {
        setPan({ x: 0, y: 0 });
      }
      return next;
    });
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    dragRef.current = {
      active: true,
      startX: event.clientX,
      startY: event.clientY,
      originX: pan.x,
      originY: pan.y,
      moved: false,
    };
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) {
      return;
    }
    const dx = event.clientX - dragRef.current.startX;
    const dy = event.clientY - dragRef.current.startY;
    if (!dragRef.current.moved && Math.hypot(dx, dy) > DRAG_THRESHOLD_PX) {
      dragRef.current.moved = true;
      setIsDragging(true);
    }
    if (dragRef.current.moved) {
      const rect = event.currentTarget.getBoundingClientRect();
      const safeZoom = zoom > 1 ? zoom : 1;
      const vw = viewBoxWidth / safeZoom;
      const vh = viewBoxHeight / safeZoom;
      const svgUnitsPerPx =
        rect.width > 0 && rect.height > 0
          ? Math.max(vw / rect.width, vh / rect.height)
          : 1 / safeZoom;
      setPan({
        x: dragRef.current.originX + dx * svgUnitsPerPx,
        y: dragRef.current.originY + dy * svgUnitsPerPx,
      });
    }
  };

  const endDrag = () => {
    if (dragRef.current.active && dragRef.current.moved) {
      suppressNextClickRef.current = true;
    }
    dragRef.current.active = false;
    setIsDragging(false);
  };

  const wrapClick = (onSelect: (code: string) => void, code: string) => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    onSelect(code);
  };

  const wrapHover = (
    onHover: (code: string | null, clientX: number, clientY: number) => void,
    code: string | null,
    event: MouseEvent
  ) => {
    if (dragRef.current.moved) {
      return;
    }
    onHover(code, event.clientX, event.clientY);
  };

  return {
    zoom,
    pan,
    isDragging,
    isInteracting: isDragging || isWheelZooming,
    minZoom,
    maxZoom,
    handleZoomIn,
    handleZoomOut,
    handleResetView,
    handleWheel,
    handlePointerDown,
    handlePointerMove,
    endDrag,
    wrapClick,
    wrapHover,
  };
}
