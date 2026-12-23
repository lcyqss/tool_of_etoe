package app.etoe.mobile;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.view.View;

/** 原生统计柱状图：主序列（完成/专注）叠加可选背景序列（应做）。 */
public class EtBarChartView extends View {
    private final float[] primary;
    private final float[] secondary;
    private final int primaryColor;
    private final int secondaryColor;
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);

    public EtBarChartView(Context c, float[] primary, float[] secondary, int primaryColor, int secondaryColor) {
        super(c);
        this.primary = primary;
        this.secondary = secondary;
        this.primaryColor = primaryColor;
        this.secondaryColor = secondaryColor;
    }

    @Override
    protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        int w = getWidth();
        int h = getHeight();
        if (w <= 0 || h <= 0 || primary == null || primary.length == 0) return;
        float max = 1f;
        for (float v : primary) if (v > max) max = v;
        if (secondary != null) for (float v : secondary) if (v > max) max = v;
        float baseline = h - 3f;
        float usable = Math.max(1f, h - 6f);
        float slot = (float) w / primary.length;
        float barW = Math.max(1f, slot * 0.62f);
        for (int i = 0; i < primary.length; i++) {
            float x = i * slot + (slot - barW) / 2f;
            if (secondary != null && i < secondary.length && secondary[i] > 0) {
                float tall = secondary[i] / max * usable;
                paint.setColor(secondaryColor);
                canvas.drawRoundRect(x, baseline - tall, x + barW, baseline, Math.min(barW / 2f, 3f), Math.min(barW / 2f, 3f), paint);
            }
            if (primary[i] > 0) {
                float tall = primary[i] / max * usable;
                paint.setColor(primaryColor);
                canvas.drawRoundRect(x, baseline - tall, x + barW, baseline, Math.min(barW / 2f, 3f), Math.min(barW / 2f, 3f), paint);
            }
        }
    }
}
