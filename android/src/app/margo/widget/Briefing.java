package app.margo.widget;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.widget.RemoteViews;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Scanner;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

// 홈 화면 위젯: Margo 브리핑 DB의 최신 항목(아침 인사)을 /api/widget(worker/index.js)에서 받아 보여 줌. 같은 응답의 일정은
// 「다가오는 일정」 위젯(Schedule)이 보여 줌 — 둘이 따로라 홈 화면에서 각자 옮기고 크기를 바꿀 수 있음.
// 안드로이드가 30분마다 부름(res/xml/widget.xml). 누르면 그 항목이 Margo 앱(없으면 브라우저)으로 열리고, ↻는 바로 새로 받기.
// 이 SDK의 d8은 안쪽 클래스에서 죽어서받아 오기는 바깥 클래스 Load로 둠.
public class Briefing extends AppWidgetProvider {
    @Override
    public void onUpdate(Context c, AppWidgetManager m, int[] ids) {
        new Load(c.getApplicationContext(), ids, goAsync()).start();
    }
}

// 네트워크는 화면 스레드에서 못 써서 따로. 못 받으면 마지막으로 받은 인사를 그대로 두고 ⚠ 이유만 덧붙임
final class Load extends Thread {
    static final int FLAGS = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;
    final Context c;
    final int[] ids;
    final BroadcastReceiver.PendingResult done;

    Load(Context c, int[] ids, BroadcastReceiver.PendingResult done) {
        this.c = c;
        this.ids = ids;
        this.done = done;
    }

    @Override
    public void run() {
        try {
            SharedPreferences p = c.getSharedPreferences("briefing", 0);
            String err = null;
            try {
                String body = fetch();
                new JSONObject(body); // 깨진 응답은 저장하지 않음
                p.edit().putString("last", body).apply();
            } catch (Exception e) {
                String m = e.getMessage();
                err = m != null && m.startsWith("HTTP") ? m : "연결 안 됨";
            }
            JSONObject o = new JSONObject(p.getString("last", "{}"));
            String info = o.optString("info"), warn = err == null ? null : "⚠ " + err;
            PendingIntent again = PendingIntent.getBroadcast(c, 0, new Intent(c, Briefing.class) // ↻: 두 위젯을 같이 새로 받음
                    .setAction(AppWidgetManager.ACTION_APPWIDGET_UPDATE).putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids), FLAGS);
            AppWidgetManager wm = AppWidgetManager.getInstance(c);

            RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.briefing); // 아침 인사 위젯
            if (o.has("title")) v.setTextViewText(R.id.title, o.optString("title"));
            v.setTextViewText(R.id.info, warn == null ? info : warn + (info.isEmpty() ? "" : " · " + info));
            v.setOnClickPendingIntent(R.id.refresh, again);
            v.setOnClickPendingIntent(R.id.root, o.has("id")
                    ? PendingIntent.getActivity(c, 0, open(Uri.parse(Config.URL + "/#/p/" + o.optString("id"))), FLAGS)
                    : again);
            wm.updateAppWidget(new ComponentName(c, Briefing.class), v);

            // 다가오는 일정 위젯: 밀어서 넘기는 목록(안드로이드 12의 RemoteCollectionItems — 따로 서비스 없이 칸을 바로 넘김)
            RemoteViews s = new RemoteViews(c.getPackageName(), R.layout.schedule);
            s.setTextViewText(R.id.head, warn == null ? "다가오는 일정" : "다가오는 일정 · " + warn);
            JSONArray ev = o.optJSONArray("events"); // 예전 응답엔 없음 → 「불러오는 중」 그대로
            if (ev != null) {
                RemoteViews.RemoteCollectionItems.Builder list = new RemoteViews.RemoteCollectionItems.Builder();
                for (int i = 0; i < ev.length(); i++) {
                    JSONObject e = ev.optJSONObject(i);
                    if (e == null) continue;
                    RemoteViews row = new RemoteViews(c.getPackageName(), R.layout.event);
                    row.setTextViewText(R.id.when, e.optString("when"));
                    row.setTextViewText(R.id.what, e.optString("title"));
                    row.setOnClickFillInIntent(R.id.row, new Intent()); // 칸을 눌러도 아래 틀(일정 DB 열기)대로
                    list.addItem(i, row);
                }
                s.setRemoteAdapter(R.id.list, list.build());
                s.setTextViewText(R.id.empty, "다가오는 일정 없음");
            }
            s.setEmptyView(R.id.list, R.id.empty);
            PendingIntent cal = PendingIntent.getActivity(c, 0, open(Uri.parse(Config.URL + "/#/p/" + Config.CAL)), FLAGS);
            s.setOnClickPendingIntent(R.id.cal, cal);
            s.setPendingIntentTemplate(R.id.list, cal);
            s.setOnClickPendingIntent(R.id.refresh, again);
            wm.updateAppWidget(new ComponentName(c, Schedule.class), s);
        } catch (JSONException e) {
            throw new RuntimeException(e); // 저장 전에 확인하므로 일어나지 않음
        } finally {
            done.finish();
        }
    }

    // 설치한 Margo 앱(PWA를 설치하면 브라우저가 만들어 주는 작은 앱, WebAPK)으로 열기. 안드로이드 12부터는 그냥 주소를 열면
    // 기본 브라우저(삼성 인터넷)로 가서, Margo 주소를 콕 집어 받는 앱을 찾아 직접 지정함(브라우저는 주소를 가리지 않고 받음).
    // 그런 앱이 없으면 예전처럼 기본 브라우저. 30분마다(↻도) 다시 찾으므로 앱을 나중에 설치해도 곧 반영됨
    Intent open(Uri u) {
        Intent i = new Intent(Intent.ACTION_VIEW, u);
        for (ResolveInfo r : c.getPackageManager().queryIntentActivities(i, PackageManager.MATCH_ALL | PackageManager.GET_RESOLVED_FILTER))
            for (int k = 0; r.filter != null && k < r.filter.countDataAuthorities(); k++)
                if (u.getHost().equalsIgnoreCase(r.filter.getDataAuthority(k).getHost()))
                    return i.setClassName(r.activityInfo.packageName, r.activityInfo.name);
        return i;
    }

    static String fetch() throws Exception {
        HttpURLConnection h = (HttpURLConnection) new URL(Config.URL + "/api/widget?db=" + Config.DB + "&cal=" + Config.CAL).openConnection();
        h.setRequestProperty("X-Widget-Key", Config.KEY);
        h.setConnectTimeout(4000); // goAsync는 10초 안에 끝나야 함
        h.setReadTimeout(4000);
        if (h.getResponseCode() != 200) throw new Exception("HTTP " + h.getResponseCode());
        Scanner s = new Scanner(h.getInputStream(), "UTF-8").useDelimiter("\\A");
        String body = s.next();
        s.close();
        return body;
    }
}
