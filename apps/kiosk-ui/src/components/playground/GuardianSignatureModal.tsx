import { useEffect, useRef, useState, type PointerEvent } from "react";
import { Button } from "@facaamigos/ui";
import { formatTime, type PlaygroundVisit } from "../../lib/playgroundEval.js";

const CANVAS_WIDTH = 500;
const CANVAS_HEIGHT = 180;
const MIN_STROKE_PX = 12;

/**
 * Modal de assinatura à mão do responsável ao marcar "Chegou" na aba Avaliações.
 * Exporta PNG enxuto (~5–20 KB) com tinta escura sobre fundo transparente.
 */
export function GuardianSignatureModal({
  visit,
  busy,
  onCancel,
  onConfirm,
}: {
  visit: PlaygroundVisit;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (signatureDataUrl: string) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const lastRef = useRef<{ x: number; y: number } | null>(null);
  const strokeLengthRef = useRef(0);
  const [hasSignature, setHasSignature] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = CANVAS_WIDTH;
    canvas.height = CANVAS_HEIGHT;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = 2.6;
    ctx.strokeStyle = "#111827";
  }, []);

  function pointFromEvent(e: PointerEvent<HTMLCanvasElement>): { x: number; y: number } | null {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return {
      x: ((e.clientX - rect.left) / rect.width) * CANVAS_WIDTH,
      y: ((e.clientY - rect.top) / rect.height) * CANVAS_HEIGHT,
    };
  }

  function handlePointerDown(e: PointerEvent<HTMLCanvasElement>) {
    if (busy) return;
    const pt = pointFromEvent(e);
    const ctx = canvasRef.current?.getContext("2d");
    if (!pt || !ctx) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    lastRef.current = pt;
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
  }

  function handlePointerMove(e: PointerEvent<HTMLCanvasElement>) {
    if (!drawingRef.current || busy) return;
    const pt = pointFromEvent(e);
    const prev = lastRef.current;
    const ctx = canvasRef.current?.getContext("2d");
    if (!pt || !prev || !ctx) return;
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
    strokeLengthRef.current += Math.hypot(pt.x - prev.x, pt.y - prev.y);
    lastRef.current = pt;
    if (!hasSignature && strokeLengthRef.current >= MIN_STROKE_PX) {
      setHasSignature(true);
    }
  }

  function handlePointerEnd() {
    drawingRef.current = false;
    lastRef.current = null;
  }

  function handleClear() {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    strokeLengthRef.current = 0;
    setHasSignature(false);
  }

  function handleConfirm() {
    const canvas = canvasRef.current;
    if (!canvas || !hasSignature || busy) return;
    onConfirm(canvas.toDataURL("image/png"));
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Assinatura do responsável de ${visit.displayName}`}
      onClick={() => !busy && onCancel()}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 90,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "rgba(15, 23, 42, 0.55)",
        padding: "16px",
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "100%",
          maxWidth: "560px",
          borderRadius: "18px",
          background: "var(--surface-card, #ffffff)",
          border: "1px solid var(--border-subtle)",
          padding: "20px",
          display: "flex",
          flexDirection: "column",
          gap: "14px",
          boxShadow: "0 20px 40px rgba(0, 0, 0, 0.2)",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px" }}>
          <div>
            <h2 style={{ margin: 0, fontSize: "20px", fontWeight: 800 }}>Assinatura do responsável</h2>
            <p style={{ margin: "4px 0 0", fontSize: "14px", color: "var(--text-muted)" }}>
              {visit.displayName} · {formatTime(visit.scheduledStart)} · peça ao responsável para assinar abaixo
            </p>
          </div>
          <button
            type="button"
            aria-label="Fechar"
            disabled={busy}
            onClick={onCancel}
            style={{
              width: "44px",
              height: "44px",
              borderRadius: "50%",
              border: "1px solid var(--border-subtle)",
              background: "var(--surface-card)",
              fontSize: "18px",
              cursor: busy ? "not-allowed" : "pointer",
            }}
          >
            ✕
          </button>
        </div>

        <div
          style={{
            position: "relative",
            borderRadius: "12px",
            border: "2px dashed var(--border-subtle, #cbd5e1)",
            background: "#ffffff",
            overflow: "hidden",
          }}
        >
          <canvas
            ref={canvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerEnd}
            onPointerCancel={handlePointerEnd}
            onPointerLeave={handlePointerEnd}
            style={{
              display: "block",
              width: "100%",
              height: "180px",
              touchAction: "none",
              cursor: "crosshair",
            }}
          />
          {!hasSignature && (
            <div
              style={{
                position: "absolute",
                inset: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                pointerEvents: "none",
                color: "#94a3b8",
                fontSize: "15px",
              }}
            >
              Assine aqui com o dedo ou caneta
            </div>
          )}
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
          <Button variant="secondary" size="md" disabled={busy || !hasSignature} onClick={handleClear} style={{ minHeight: "48px" }}>
            Limpar
          </Button>
          <div style={{ display: "flex", gap: "10px" }}>
            <Button variant="secondary" size="md" disabled={busy} onClick={onCancel} style={{ minHeight: "48px" }}>
              Cancelar
            </Button>
            <Button variant="primary" size="lg" disabled={busy || !hasSignature} onClick={handleConfirm} style={{ minHeight: "48px" }}>
              {busy ? "Salvando..." : "Confirmar chegada"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
