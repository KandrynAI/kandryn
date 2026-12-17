/**
 * Fixture repositories for the stack detector: one per stack Kandryn
 * supported before M-1, plus the M-1 cases. Every file here is written for
 * these tests; none is copied from a real repository.
 *
 * `stackProfiles.before.json` beside it holds what the detector returned for
 * each SUPPORTED fixture before M-1 (captured by running the old detector on
 * these exact inputs). detector.test.ts holds the current detector to it, so
 * any change for an existing stack fails the build.
 */
export interface StackFixture {
  files: Record<string, string>;
}

export const SUPPORTED_FIXTURES: Record<string, StackFixture> = {
  "node-javascript": {
    files: { "package.json": '{"name":"a","dependencies":{"pg":"8.0.0"}}', "src/index.js": "module.exports = 1;\n", "yarn.lock": "" },
  },
  "react-typescript": {
    files: {
      "package.json": '{"name":"b","devDependencies":{"jest":"29.0.0"}}',
      "tsconfig.json": "{}",
      "jest.config.js": "module.exports = {};\n",
      "src/App.tsx": "export const App = () => null;\n",
      "src/App.test.ts": "test('x', () => {});\n",
    },
  },
  angular: {
    files: { "package.json": "{}", "angular.json": "{}", "tsconfig.json": "{}", "src/app/app.component.ts": "", "src/app/app.component.spec.ts": "" },
  },
  vue: { files: { "package.json": "{}", "vue.config.js": "", "src/main.js": "" } },
  "dotnet-sqlserver-xunit": {
    files: {
      "Api/Api.csproj": '<Project><ItemGroup><PackageReference Include="xunit" Version="2.4.0" /></ItemGroup></Project>',
      "Api/Program.cs": "builder.Services.AddDbContext<Db>(o => o.UseSqlServer(cs));\n",
      "Api/appsettings.json": '{"ConnectionStrings":{}}',
    },
  },
  "dotnet-postgres-nunit": {
    files: {
      "Svc/Svc.csproj": '<Project><ItemGroup><PackageReference Include="Npgsql" /><PackageReference Include="NUnit" /></ItemGroup></Project>',
      "Svc/Startup.cs": "",
    },
  },
  "java-maven": { files: { "pom.xml": "<project/>", "src/main/java/App.java": "", "src/test/java/AppTest.java": "import org.junit.Test;" } },
  "java-gradle-mysql": { files: { "build.gradle": "", "src/main/resources/mysql.properties": "", "src/main/java/App.java": "" } },
  "python-pytest": { files: { "requirements.txt": "flask\npytest\n", "app/main.py": "", "tests/test_main.py": "" } },
  go: { files: { "go.mod": "module x\n", "cmd/main.go": "package main\n" } },
  "objective-c": {
    files: {
      "package.json": "{}",
      "ios/App/AppDelegate.m": '#import "AppDelegate.h"\n\n@implementation AppDelegate\n@end\n',
      "ios/App/ViewController.m": '#import <UIKit/UIKit.h>\n@interface ViewController ()\n@end\n',
      "ios/App/AppDelegate.h": "",
    },
  },
  matlab: {
    files: {
      "analysis/smooth.m": "function y = smooth(x)\n% SMOOTH a moving average\n  y = x;\nend\n",
      "analysis/plotall.m": "% PLOTALL draw every series\nfunction plotall(d)\n  plot(d);\nend\n",
    },
  },
  empty: { files: {} },
};

/** A routine written for these tests in the M routine layout: name and comment, then a ";;" second line. */
function routine(name: string, body = " Q\n"): string {
  return `${name} ;TEST/AB - SAMPLE ROUTINE ;2026-01-01\n ;;1.0;SAMPLE;**1**;Jan 01, 2026\n${body}`;
}

/** M-1 fixtures. Keys are file paths; content is written for these tests. */
export const M_FIXTURES: Record<string, StackFixture> = {
  vista: {
    files: {
      "Packages.csv": "Package Name,Directory Name,Prefixes,File Numbers,File Names,Globals\nSample,Sample,ZZS,,,\n",
      "Packages/Sample/Routines/ZZSA.m": routine("ZZSA"),
      "Packages/Sample/Routines/ZZSB.m": routine("ZZSB", "EN ;\n D ^ZZSA\n Q\n"),
      "Packages/Sample/Routines/ZZSC.m": routine("ZZSC"),
      "Packages/Sample/Routines/ZZSUT.m": routine("ZZSUT", "EN D EN^%ut($T(+0)) Q\nT1 ; @TEST one\n D CHKEQ^%ut(1,1) Q\n"),
      "Packages/Sample/Routines/_ZZS.m": routine("%ZZS"),
    },
  },
  "m-no-packages": {
    files: {
      "src/ZZTA.m": routine("ZZTA"),
      "src/ZZTB.m": routine("ZZTB"),
      "src/ZZTC.m": routine("ZZTC"),
      "README.md": "routines\n",
    },
  },
  /** M routines beside a JavaScript tool: M wins, because writing JavaScript into it is the harm. */
  mixed: {
    files: {
      "package.json": "{}",
      "tools/build.js": "",
      "routines/ZZMA.m": routine("ZZMA"),
      "routines/ZZMB.m": routine("ZZMB"),
      "routines/ZZMC.m": routine("ZZMC"),
    },
  },
  /** Mostly Objective-C, one file that happens to look like a routine: not M. */
  "mixed-objc-majority": {
    files: {
      "package.json": "{}",
      "ios/A.m": '#import "A.h"\n@implementation A\n@end\n',
      "ios/B.m": '#import "B.h"\n@implementation B\n@end\n',
      "ios/C.m": '#import "C.h"\n@interface C ()\n@end\n',
      "ios/ZZX.m": routine("ZZX"),
    },
  },
};
