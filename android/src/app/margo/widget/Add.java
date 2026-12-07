package app.margo.widget;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.os.Bundle;
import android.widget.Toast;

// 앱 아이콘을 누르면 홈 화면에 위젯을 바로 놓을지 물어봄 — 아침 인사가 아직 없으면 그것, 있으면 다가오는 일정.
// 그걸 못 하는 런처면 직접 넣는 법을 알려 줌
public class Add extends Activity {
    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        AppWidgetManager m = getSystemService(AppWidgetManager.class);
        ComponentName w = new ComponentName(this, m.getAppWidgetIds(new ComponentName(this, Briefing.class)).length == 0 ? Briefing.class : Schedule.class);
        if (!m.isRequestPinAppWidgetSupported() || !m.requestPinAppWidget(w, null, null))
            Toast.makeText(getApplicationContext(), "홈 화면 빈 곳을 길게 눌러 위젯 → Margo 위젯에서 「아침 인사」·「다가오는 일정」을 넣어 주세요", Toast.LENGTH_LONG).show();
        finish();
    }
}
