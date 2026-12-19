package com.example.iresponderapp.util;

import android.app.Activity;
import android.graphics.Rect;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;

/** One inset owner per screen: system bars and keyboard must not cover controls. */
public final class KeyboardInsets {
    private KeyboardInsets() {}
    public static void install(Activity activity) {
        ViewGroup content = activity.findViewById(android.R.id.content);
        if (content != null && content.getChildCount() > 0) install(activity, content.getChildAt(0));
    }
    public static void install(Activity activity, View root) {
        WindowCompat.setDecorFitsSystemWindows(activity.getWindow(), false);
        activity.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        WindowCompat.getInsetsController(activity.getWindow(), root).setAppearanceLightStatusBars(true);
        WindowCompat.getInsetsController(activity.getWindow(), root).setAppearanceLightNavigationBars(true);
        int left=root.getPaddingLeft(), top=root.getPaddingTop(), right=root.getPaddingRight(), bottom=root.getPaddingBottom();
        ViewCompat.setOnApplyWindowInsetsListener(root, (view, insets) -> {
            Insets bars=insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            int keyboard=insets.getInsets(WindowInsetsCompat.Type.ime()).bottom;
            // Insets overlap: max, rather than adding the navigation bar twice.
            view.setPadding(left+bars.left,top+bars.top,right+bars.right,bottom+Math.max(bars.bottom,keyboard));
            if (insets.isVisible(WindowInsetsCompat.Type.ime())) view.post(() -> revealFocus(activity));
            return insets;
        });
        root.getViewTreeObserver().addOnGlobalFocusChangeListener((oldFocus,newFocus) -> {
            if(newFocus != null) newFocus.post(() -> revealFocus(activity));
        });
        ViewCompat.requestApplyInsets(root);
    }
    private static void revealFocus(Activity activity) {
        View focused=activity.getCurrentFocus();
        if(focused == null || !focused.isShown()) return;
        Rect bounds=new Rect(); focused.getDrawingRect(bounds);
        bounds.bottom += (int)(12 * focused.getResources().getDisplayMetrics().density);
        focused.requestRectangleOnScreen(bounds,false);
    }
}
