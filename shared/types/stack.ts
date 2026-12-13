export type StackProfile = {
  frontend: 'react' | 'angular' | 'vue' | 'none';
  backend: 'nodejs' | 'dotnet' | 'java-spring' | 'python' | 'go';
  database: 'postgresql' | 'sqlserver' | 'oracle' | 'mysql' | 'sqlite' | 'unknown';
  language: 'typescript' | 'javascript' | 'csharp' | 'java' | 'python' | 'go';
  testFramework: 'jest' | 'jasmine' | 'xunit' | 'junit' | 'pytest' | 'none';
  packageManager: 'npm' | 'yarn' | 'maven' | 'gradle' | 'nuget' | 'pip' | 'go';
};
