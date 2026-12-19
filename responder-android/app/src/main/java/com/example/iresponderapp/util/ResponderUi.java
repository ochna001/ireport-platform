package com.example.iresponderapp.util;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.widget.TextView;
public final class ResponderUi {
 private ResponderUi() {}
 public static void badge(TextView view,String label,int foreground,int background) {
  float density=view.getResources().getDisplayMetrics().density;
  GradientDrawable shape=new GradientDrawable();shape.setColor(background);shape.setCornerRadius(16*density);
  view.setBackground(shape);view.setText(label);view.setTextColor(foreground);view.setTextSize(12);
  view.setTypeface(null,Typeface.BOLD);view.setPadding((int)(12*density),(int)(6*density),(int)(12*density),(int)(6*density));
 }
 public static void status(TextView view,String code,String label) {
  String state=code==null?"":code.toLowerCase(java.util.Locale.ROOT);
  int fg=Color.rgb(71,85,105),bg=Color.rgb(241,245,249);
  if(state.equals("assigned")||state.equals("pending")){fg=Color.rgb(146,64,14);bg=Color.rgb(254,243,199);}
  else if(state.equals("in_progress")||state.equals("responding")){fg=Color.rgb(29,78,216);bg=Color.rgb(219,234,254);}
  else if(state.equals("resolved")||state.equals("closed")){fg=Color.rgb(6,95,70);bg=Color.rgb(209,250,229);}
  else if(state.equals("rejected")||state.equals("cancelled")){fg=Color.rgb(153,27,27);bg=Color.rgb(254,226,226);}
  String text=label.toLowerCase(java.util.Locale.ROOT);
  badge(view,text.isEmpty()?"Needs review":Character.toUpperCase(text.charAt(0))+text.substring(1),fg,bg);
 }
}
